/////////////////////////////////// IMPORTS ///////////////////////////////////
import { useCallback, useEffect, useRef, useState } from 'react'
import ReserveTableModal, { PENDING_RESERVATION_KEY } from '../components/ReserveTableModal'

// initialize firebase app (read-only live listener; all writes go through /api/reservations)
import { doc, onSnapshot } from 'firebase/firestore'
import { db } from '../firebase'


////////////////////////////////// CONSTANTS //////////////////////////////////

const TABLES_LIST = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']
const START_TIME = 18 // 6PM ET


/////////////////////////////////// HELPERS ///////////////////////////////////

// retrieves the date of the upcoming saturday reservation
function getUpcomingSaturday() {
  const etNow = new Date(
    new Date().toLocaleString('en-US', { timeZone: 'America/New_York' })
  )
  const day = etNow.getDay()
  const hour = etNow.getHours() + etNow.getMinutes() / 60
  const offset = day === 6 ? (hour < START_TIME ? 0 : 7) : 6 - day
  return new Date(etNow.getFullYear(), etNow.getMonth(), etNow.getDate() + offset)
}

// formats a date as yyyy-mm-dd
function formatDateId(date) {
  const yyyy = date.getFullYear()
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

// gets the time a hold expires at, as ms
function getHoldExpiresMs(hold) {
  if (!hold) return 0
  if (typeof hold.expiresAt === 'number') return hold.expiresAt
  if (typeof hold.expiresAt?.toMillis === 'function') return hold.expiresAt.toMillis()
  return 0
}

// determines whether a table is occupied by a hold or reservation
function isSlotOccupied(entry, holds = {}, label = '', nowMs = Date.now()) {
  // an email is reserved, and empty string is held
  if (typeof entry === 'string' && entry.trim().length > 0) return true
  // otherwise, returns true only if the hold has not expired yet
  return getHoldExpiresMs(holds?.[label]) > nowMs
}

// reads and validates the temporary reservation draft saved before checkout
function readPendingReservation() {
  try {
    // reads the JSON string from sessionStorage, which is cleared when the tab closes
    const raw = sessionStorage.getItem(PENDING_RESERVATION_KEY)
    if (!raw) return null

    // converts the JSON string back into a JS object
    const parsed = JSON.parse(raw)

    // chaining safely reads nested fields without crashing if an object is missing
    const tables = parsed?.guest?.reservationInfo?.tables
    const email = parsed?.guest?.contactInfo?.email

    // makes sure the draft has the minimum fields needed to release or confirm a hold
    if (!parsed?.docId || !Array.isArray(tables) || tables.length === 0 || !email) return null
    return parsed

  // if storage is blocked or the JSON is corrupted, fails safely
  } catch {
    return null
  }
}


////////////////////////////////// TEMPLATES //////////////////////////////////

// the tables between guests on the floor plan
function Table({ className = '', label, reserved }) {
  return (
    <div className={`m-0.5 sm:m-1 flex items-center justify-center shrink-0 rounded-sm ${className} ${reserved ? 'bg-rose-200' : 'bg-taupe-700'}`}>
      <p className="text-white font-bold text-xs sm:text-sm md:text-base">{label}</p>
    </div>
  )
}

// the guests around tables on the floor plan
function Person({ rotation = 0, reserved }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth={1.5}
      stroke={reserved ? '#fecdd3' : '#473c39'}
      style={{ transform: `rotate(${rotation}deg)` }}
      className="size-7 sm:size-8 md:size-9 shrink-0"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M17.982 18.725A7.488 7.488 0 0 0 12 15.75a7.488 7.488 0 0 0-5.982 2.975m11.963 0a9 9 0 1 0-11.963 0m11.963 0A8.966 8.966 0 0 1 12 21a8.966 8.966 0 0 1-5.982-2.275M15 9.75a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"
      />
    </svg>
  )
}


////////////////////////////////// REACT PAGE //////////////////////////////////

function ReservationPage() {


  ///////////////////////////////// VARIABLES /////////////////////////////////

  // uses the helpers to get the reservation date & format it
  const upcomingSaturday = getUpcomingSaturday()
  const reservationDocId = formatDateId(upcomingSaturday)

  // useStates
  const [reservedTables, setReservedTables] = useState({})
  const [activeHolds, setActiveHolds] = useState({})
  const [conflictNotice, setConflictNotice] = useState('')
  const [showReserveModal, setShowReserveModal] = useState(false)
  const [tablesToReserve, setTablesToReserve] = useState([])
  const [conflictTables, setConflictTables] = useState(null)
  // null | 'saving' | 'success' | 'failed' | 'conflict' | 'error'
  const [paymentStatus, setPaymentStatus] = useState(null)
  const [pendingRetry, setPendingRetry] = useState(null)
  const [postPaymentConflict, setPostPaymentConflict] = useState(null)

  // derived boolean so we don't duplicate reservationSuccess state
  const reservationSuccess = paymentStatus === 'success'

  // useRefs 
  const tablesToReserveRef = useRef(tablesToReserve)
  const showModalRef = useRef(showReserveModal)
  // silences live conflict modals while confirming or right after a successful booking
  const isFinalizingOrSuccessRef = useRef(false)
  const handledReturnRef = useRef(false)
  const cleanupInFlightRef = useRef(false)
  // tracks the holdToken of this tab, so onSnapshot ignores this user's hold
  const myHoldTokenRef = useRef(null)

  // sets the refs on state change
  useEffect(() => { tablesToReserveRef.current = tablesToReserve }, [tablesToReserve])
  useEffect(() => { showModalRef.current = showReserveModal }, [showReserveModal])


  ///////////////////////////////// FUNCTIONS /////////////////////////////////

  // determines whether a given table is reserved by a hold or reservation
  function isTableReserved(label) {
    return isSlotOccupied(reservedTables[label], activeHolds, label)
  }

  // allows a user to select an available table from the floor plan
  function toggleTable(table) {
    // doesn't allow a reserved table to be selected
    if (isTableReserved(table.label)) return

    // resets error/success message useStates on user click
    setConflictNotice('')
    setConflictTables(null)
    // resets the payment status if valid
    if (paymentStatus !== 'saving' && paymentStatus !== 'error') {
      setPaymentStatus(null)
      isFinalizingOrSuccessRef.current = false
    }

    // adds the clicked table to the list of tables to reserve
    setTablesToReserve((prev) =>
      prev.some((t) => t.label === table.label)
        ? prev.filter((t) => t.label !== table.label)
        : [...prev, table]
    )
  }

  // closes the reservation modal by hiding it
  function closeReserveModal() {
    setShowReserveModal(false)
  }


  //////////////////////////////// USECALLBACKS ////////////////////////////////

  // releases a user's pending hold on the server (cancellation, failed payment)
  const releaseHold = useCallback((pending) => {
    // nothing to release if there is no holdToken attached to this draft
    if (!pending?.holdToken) return

    // sends a background request to free the tables back to null and delete the hold key
    fetch('/api/reservations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'release',
        docId: pending.docId,
        tablesList: TABLES_LIST,
        labelsList: pending.guest.reservationInfo.tables,
        holdToken: pending.holdToken,
      }),
    // logs errors instead of throwing so the UI doesn't crash if cleanup fails
    }).catch((err) => console.error('Failed to release hold:', err))
  }, [])

  // asks the server to sweep and delete any expired holds found in the db
  const triggerCleanup = useCallback((docId) => {
    // skips if a cleanup request is already running so we don't spam the API
    if (cleanupInFlightRef.current) return
    cleanupInFlightRef.current = true

    fetch('/api/reservations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'cleanup',
        docId,
        tablesList: TABLES_LIST,
        labelsList: TABLES_LIST,
      }),
    })
      .catch((err) => console.error('Failed to clean up expired holds:', err))
      // unlocks the ref once the request finishes (whether it succeeded or failed)
      .finally(() => {
        cleanupInFlightRef.current = false
      })
  }, [])

  // finalizes a paid reservation on the server after MX Merchant returns ?paid=true
  const confirmPaidReservation = useCallback(async (pending) => {
    // shows "FINALIZING..." and clears any old retry draft while the request runs
    setPaymentStatus('saving')
    setPendingRetry(null)
    // silences live conflict modals while we verify/save the booking
    isFinalizingOrSuccessRef.current = true

    try {
      // asks the server transaction to verify the hold token & TTL, then locks in the email
      const response = await fetch('/api/reservations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'confirm',
          docId: pending.docId,
          tablesList: TABLES_LIST,
          labelsList: pending.guest.reservationInfo.tables,
          prices: pending.prices,
          guest: pending.guest,
          holdToken: pending.holdToken,
        }),
      })

      // 409 = tables were claimed or the hold was invalidated in a rare race right as payment finished
      if (response.status === 409) {
        const data = await response.json().catch(() => ({}))
        // clears local hold tracking since this hold is no longer usable
        sessionStorage.removeItem(PENDING_RESERVATION_KEY)
        myHoldTokenRef.current = null
        isFinalizingOrSuccessRef.current = false
        setPaymentStatus('conflict')
        // saves the guest's booking details so the modal can show what to tell the restaurant
        setPostPaymentConflict({
          takenLabels: data.takenLabels ?? pending.guest.reservationInfo.tables,
          pending,
        })
        return
      }

      // treats other invalid responses (like 500) as a transient error so the user can retry
      if (!response.ok) {
        throw new Error(`Confirm failed with status ${response.status}`)
      }

      // if success, wipes the draft, clears the active hold token, and resets local selection
      sessionStorage.removeItem(PENDING_RESERVATION_KEY)
      myHoldTokenRef.current = null
      setTablesToReserve([])
      setPaymentStatus('success')

    // network/server hiccup keeps 'pending' in pendingRetry so the RETRY button can re-send it
    } catch (err) {
      console.error('Failed to confirm paid reservation:', err)
      isFinalizingOrSuccessRef.current = false
      setPendingRetry(pending)
      setPaymentStatus('error')
    }
  }, [])
  

  ///////////////////////////////// USEEFFECTS /////////////////////////////////

  // handles a ?paid=true or ?paid=false redirect back from MX Merchant
  useEffect(() => {
    // guards against running twice
    if (handledReturnRef.current) return

    // only acts if the URL actually contains a payment result query param
    const paidParam = new URLSearchParams(window.location.search).get('paid')
    if (paidParam !== 'true' && paidParam !== 'false') return

    // if MX Merchant redirected the iframe to our page, pop the top window to that URL first
    if (window.self !== window.top) {
      window.top.location.href = window.location.href
      return
    }

    handledReturnRef.current = true

    // cleans ?paid=... from the URL so refreshes don't re-trigger confirmation
    const url = new URL(window.location.href)
    url.searchParams.delete('paid')
    window.history.replaceState({}, '', url.pathname + url.search + url.hash)

    // pulls the saved guest/hold draft from sessionStorage for this tab
    const pending = readPendingReservation()

    // if a payment is cancelled or declined
    if (paidParam === 'false') {
      // clear local tracking
      sessionStorage.removeItem(PENDING_RESERVATION_KEY)
      // release the hold
      myHoldTokenRef.current = null
      releaseHold(pending)
      // show the failed banner
      setPaymentStatus('failed')
      return
    }

    // if ?paid=true arrived with no draft (e.g., manual reload/visit), exit quietly
    if (!pending) {
      sessionStorage.removeItem(PENDING_RESERVATION_KEY)
      myHoldTokenRef.current = null
      return
    }

    // finalize the reservation (the server's 409 check is the single source of truth for hold validity)
    confirmPaidReservation(pending)
  }, [confirmPaidReservation, releaseHold])

  // real-time Firestore listener for table availability and active TTL holds
  useEffect(() => {
    // points to this Saturday's RESERVATIONS document
    const docRef = doc(db, 'RESERVATIONS', reservationDocId)

    // subscribes to live updates so the floor plan stays in sync without manual refreshes
    const unsubscribe = onSnapshot(
      docRef,
      (snap) => {

        // defaults to empty maps if the document hasn't been created yet
        const data = snap.exists() ? snap.data() : {}
        const nextReserved = data.tables ?? {}
        const nextHolds = data.holds ?? {}
        const nowMs = Date.now()

        // updates UI state so tables show as open, held, or confirmed
        setReservedTables(nextReserved)
        setActiveHolds(nextHolds)

        // asks the server to prune expired holds and reset "" tables to null
        const hasExpiredHold = Object.values(nextHolds).some((hold) => getHoldExpiresMs(hold) <= nowMs)
        if (hasExpiredHold) {
          triggerCleanup(reservationDocId)
        }

        // reads the latest selection & hold token from refs so this effect doesn't need to re-subscribe
        const pending = tablesToReserveRef.current
        const myToken = myHoldTokenRef.current

        // only treat a table as a conflict if it is occupied AND not held by this customer
        const isTakenBySomeoneElse = (label) => {
          if (!isSlotOccupied(nextReserved[label], nextHolds, label, nowMs)) return false
          if (myToken && nextHolds[label]?.token === myToken) return false
          return true
        }

        // checks if any table the user currently has selected was just claimed by someone else
        const takenLabels = pending
          .filter((t) => isTakenBySomeoneElse(t.label))
          .map((t) => t.label)

        if (takenLabels.length > 0) {
          // drops the taken tables from their selection so they can't try to reserve them
          setTablesToReserve(pending.filter((t) => !isTakenBySomeoneElse(t.label)))

          // avoids popping a conflict notice if this tab just finished confirming its own booking
          if (!isFinalizingOrSuccessRef.current) {
            // if the modal is open, close it and show the pre-payment conflict modal
            if (showModalRef.current) {
              setShowReserveModal(false)
              setConflictTables(takenLabels)
            // otherwise, show a short banner above the floor plan
            } else {
              setConflictNotice(
                `Table${takenLabels.length > 1 ? 's' : ''} ${takenLabels.join(', ')} ${
                  takenLabels.length > 1 ? 'were' : 'was'
                } just reserved.`
              )
            }
          }
        }
      },

      // listener error
      (err) => console.error('Live reservation listener error:', err)
    )

    // cleans up the Firestore listener when the date changes or the page unmounts
    return () => unsubscribe()
  }, [reservationDocId, triggerCleanup])


  //////////////////////////////////// JSX ////////////////////////////////////

  return (
    <div className='flex justify-center items-center w-screen h-screen'>
      <div className='flex flex-col w-full h-full justify-center items-center bg-taupe-700'>

        {/* HEADER */}
        <div className='flex flex-col xl:w-3/4 lg:w-3/4 md:w-3/4 sm:w-5/6 w-11/12 pt-4 pb-2 justify-center items-center text-center'>
          
          {/* Prompt */}
          <p className='text-white italic'>
            select all the tables you would like to reserve
          </p>

          {/* Status Messages */}
          {paymentStatus === 'saving' ? (
            <p className="text-zinc-200 pt-2 leading-4 font-bold font-stretch-125% text-[11px]">
              FINALIZING YOUR RESERVATION...
            </p>
          ) : paymentStatus === 'success' ? (
            <p className="text-emerald-200 pt-2 leading-4 font-bold font-stretch-125% text-[11px]">
              PAYMENT RECEIVED. YOU WILL RECEIVE AN EMAIL CONFIRMING YOUR RESERVATION SHORTLY.
            </p>
          ) : paymentStatus === 'failed' ? (
            <p className="text-rose-300 pt-2 leading-4 font-bold font-stretch-125% text-[11px]">
              PAYMENT DID NOT GO THROUGH. YOUR TABLES WERE NOT RESERVED — PLEASE TRY AGAIN.
            </p>
          ) : paymentStatus === 'error' ? (
            <div className="flex flex-col items-center gap-y-1.5 pt-2">
              <p className="text-rose-300 leading-4 font-bold font-stretch-125% text-[11px]">
                PAYMENT RECEIVED, BUT WE COULD NOT SAVE YOUR RESERVATION.
              </p>
              {pendingRetry && (
                <button
                  type="button"
                  onClick={() => confirmPaidReservation(pendingRetry)}
                  className="bg-roses-red text-white text-[11px] font-bold px-3 py-1 rounded-md cursor-pointer"
                >
                  RETRY SAVING RESERVATION
                </button>
              )}
            </div>
          ) : (
            <p className="text-rose-300 pt-2 leading-4 font-bold font-stretch-125% text-[11px]">
              {conflictNotice.toUpperCase()}
            </p>
          )}
        </div>


        {/* FLOOR PLAN */}
        <div className='flex flex-col xl:w-3/4 lg:w-3/4 md:w-3/4 sm:w-5/6 w-11/12 h-11/12 bg-white border-2 border-taupe-900 justify-center items-center'>
          {/* Top 1/3 */}
          <div className='flex flex-row justify-center items-center h-1/3 w-full'>
            {/* bump-in */}
            <div className='flex flex-row justify-center items-center h-full w-1/3'>
              <button
                type="button"
                disabled={isTableReserved(TABLES_LIST[0])}
                onClick={() => toggleTable({ label: TABLES_LIST[0], number: 4 })}
                className={`flex flex-col justify-center items-center ${tablesToReserve.some(t => t.label === TABLES_LIST[0]) && 'bg-emerald-200'} ${!isTableReserved(TABLES_LIST[0]) && 'hover:bg-zinc-200 cursor-pointer'} rounded-xl p-2`}
              >
                <Person rotation={0} reserved={isTableReserved(TABLES_LIST[0])} />
                <div className='flex flex-row justify-center items-center'>
                  <Person rotation={270} reserved={isTableReserved(TABLES_LIST[0])} />
                  <Table className="w-6 h-12 sm:w-6.75 sm:h-13.5 md:w-7.5 md:h-15" label={TABLES_LIST[0]} reserved={isTableReserved(TABLES_LIST[0])} />
                  <Person rotation={90} reserved={isTableReserved(TABLES_LIST[0])} />
                </div>
                <Person rotation={180} reserved={isTableReserved(TABLES_LIST[0])} />
              </button>
            </div>
            <div className='flex flex-1 h-full bg-zinc-300' />
          </div>

          {/* Middle 1/3 */}
          <div className='flex flex-row justify-center items-center h-1/3 w-full'>
            {/* 3 identical 2-tops */}
            <div className='flex flex-col h-2/3 w-1/3 justify-center items-center gap-y-1'>
              {[1, 2, 3].map((idx) => (
                <button
                  key={TABLES_LIST[idx]}
                  type="button"
                  disabled={isTableReserved(TABLES_LIST[idx])}
                  onClick={() => toggleTable({ label: TABLES_LIST[idx], number: 2 })}
                  className={`flex flex-row justify-center items-center h-1/3 ${tablesToReserve.some(t => t.label === TABLES_LIST[idx]) && 'bg-emerald-200'} ${!isTableReserved(TABLES_LIST[idx]) && 'hover:bg-zinc-200 cursor-pointer'} rounded-xl px-2 py-1`}
                >
                  <Person rotation={270} reserved={isTableReserved(TABLES_LIST[idx])} />
                  <Table className="w-6 h-6 sm:w-6.75 sm:h-6.75 md:w-7.5 md:h-7.5" label={TABLES_LIST[idx]} reserved={isTableReserved(TABLES_LIST[idx])} />
                  <Person rotation={90} reserved={isTableReserved(TABLES_LIST[idx])} />
                </button>
              ))}
            </div>

            {/* 6-top */}
            <div className='flex flex-col justify-center items-center h-full w-1/3 md:w-1/4 lg:w-1/5 xl:w-1/5'>
              <button
                type="button"
                disabled={isTableReserved(TABLES_LIST[4])}
                onClick={() => toggleTable({ label: TABLES_LIST[4], number: 6 })}
                className={`flex flex-col justify-center items-center ${tablesToReserve.some(t => t.label === TABLES_LIST[4]) && 'bg-emerald-200'} ${!isTableReserved(TABLES_LIST[4]) && 'hover:bg-zinc-200 cursor-pointer'} rounded-xl p-2`}
              >
                <Person rotation={0} reserved={isTableReserved(TABLES_LIST[4])} />
                <div className='flex flex-row justify-center items-center'>
                  <div className='flex flex-col gap-y-0.5 sm:gap-y-0.75 md:gap-y-1'>
                    <Person rotation={270} reserved={isTableReserved(TABLES_LIST[4])} />
                    <Person rotation={270} reserved={isTableReserved(TABLES_LIST[4])} />
                  </div>
                  <Table className="w-6 h-17.5 sm:w-6.75 sm:h-19.75 md:w-7.5 md:h-22" label={TABLES_LIST[4]} reserved={isTableReserved(TABLES_LIST[4])} />
                  <div className='flex flex-col gap-y-0.5 sm:gap-y-0.75 md:gap-y-1'>
                    <Person rotation={90} reserved={isTableReserved(TABLES_LIST[4])} />
                    <Person rotation={90} reserved={isTableReserved(TABLES_LIST[4])} />
                  </div>
                </div>
                <Person rotation={180} reserved={isTableReserved(TABLES_LIST[4])} />
              </button>
            </div>

            <div className='flex flex-1 h-full bg-zinc-300' />
          </div>

          {/* Bottom 1/3 */}
          <div className='flex flex-row justify-center items-center h-1/3 w-full'>
            {/* bench */}
            <div className='flex flex-row justify-center items-center gap-x-0.5 md:gap-x-1 w-5/12 md:w-1/3 h-full'>
              {/* 5-top */}
              <button
                type="button"
                disabled={isTableReserved(TABLES_LIST[5])}
                onClick={() => toggleTable({ label: TABLES_LIST[5], number: 5 })}
                className={`flex flex-col justify-center items-center ${tablesToReserve.some(t => t.label === TABLES_LIST[5]) && 'bg-emerald-200'} ${!isTableReserved(TABLES_LIST[5]) && 'hover:bg-zinc-200 cursor-pointer'} rounded-xl px-1 py-2`}
              >
                <div className='flex flex-row justify-center items-center'>
                  <Person rotation={270} reserved={isTableReserved(TABLES_LIST[5])} />
                  <div className='flex flex-col justify-center items-center'>
                    <div className='flex flex-row'>
                      <Person rotation={0} reserved={isTableReserved(TABLES_LIST[5])} />
                      <Person rotation={0} reserved={isTableReserved(TABLES_LIST[5])} />
                    </div>
                    <Table className="w-17 h-6 sm:w-19.5 sm:h-6.75 md:w-22 md:h-7.5" label={TABLES_LIST[5]} reserved={isTableReserved(TABLES_LIST[5])} />
                    <div className='flex flex-row gap-x-0 sm:gap-x-px md:gap-x-0.5'>
                      <Person rotation={180} reserved={isTableReserved(TABLES_LIST[5])} />
                      <Person rotation={180} reserved={isTableReserved(TABLES_LIST[5])} />
                    </div>
                  </div>
                </div>
              </button>

              {/* 2-top */}
              <button
                type="button"
                disabled={isTableReserved(TABLES_LIST[6])}
                onClick={() => toggleTable({ label: TABLES_LIST[6], number: 2 })}
                className={`flex flex-col justify-center items-center ${tablesToReserve.some(t => t.label === TABLES_LIST[6]) && 'bg-emerald-200'} ${!isTableReserved(TABLES_LIST[6]) && 'hover:bg-zinc-200 cursor-pointer'} rounded-xl px-1 py-2`}
              >
                <div className='flex flex-col justify-center items-center'>
                  <Person rotation={0} reserved={isTableReserved(TABLES_LIST[6])} />
                  <Table className="w-6 h-6 sm:w-6.75 sm:h-6.75 md:w-7.5 md:h-7.5" label={TABLES_LIST[6]} reserved={isTableReserved(TABLES_LIST[6])} />
                  <Person rotation={180} reserved={isTableReserved(TABLES_LIST[6])} />
                </div>
              </button>
            </div>

            {/* window seats */}
            <div className='flex flex-col justify-end items-center h-full w-1/3'>
              <button
                type="button"
                disabled={isTableReserved(TABLES_LIST[7])}
                onClick={() => toggleTable({ label: TABLES_LIST[7], number: 4 })}
                className={`flex flex-col ${tablesToReserve.some(t => t.label === TABLES_LIST[7]) && 'bg-emerald-200'} ${!isTableReserved(TABLES_LIST[7]) && 'hover:bg-zinc-200 cursor-pointer'} rounded-xl p-2 mb-0.5`}
              >
                <div className='flex flex-row justify-center items-center'>
                  <Person rotation={0} reserved={isTableReserved(TABLES_LIST[7])} />
                  <Person rotation={0} reserved={isTableReserved(TABLES_LIST[7])} />
                  <Person rotation={0} reserved={isTableReserved(TABLES_LIST[7])} />
                  <Person rotation={0} reserved={isTableReserved(TABLES_LIST[7])} />
                </div>
                <Table className="w-30 h-6 sm:w-35 sm:h-6.75 md:w-40 md:h-7.5" label={TABLES_LIST[7]} reserved={isTableReserved(TABLES_LIST[7])} />
              </button>
            </div>

            <div className='flex flex-1 h-full xl:bg-zinc-300 lg:bg-zinc-300 md:bg-zinc-300' />
          </div>
        </div>


        {/* FOOTER */}
        <div className='flex xl:w-3/4 lg:w-3/4 md:w-3/4 sm:w-5/6 w-11/12 py-2 justify-between items-center'>
          {/* Date Indicator */}
          <p className='text-white font-bold'>
            {upcomingSaturday.toLocaleDateString('en-US', {
              weekday: 'short', month: 'short', day: 'numeric', year: 'numeric'
            }).replace(',', '.').toUpperCase()}
          </p>

          {/* Reservation Button */}
          <button
            type="button"
            // only clickable if tables are selected
            disabled={tablesToReserve.length === 0 || paymentStatus === 'saving'}
            onClick={() => {
              isFinalizingOrSuccessRef.current = false
              setPaymentStatus(null)
              setConflictTables(null)
              setShowReserveModal(true)
            }}
            className={`${tablesToReserve.length > 0 && paymentStatus !== 'saving' ? 'bg-roses-red cursor-pointer' : 'bg-taupe-300 cursor-not-allowed'} px-4 py-1 rounded-lg`}
          >
            <p className='text-white font-bold'>RESERVE NOW</p>
          </button>
        </div>
      </div>

      {/* RESERVATION MODAL */}
      {showReserveModal && (
        <ReserveTableModal
          upcomingSaturday={upcomingSaturday}
          docId={reservationDocId}
          totalNumber={tablesToReserve.reduce((acc, t) => acc + t.number, 0)}
          selectedTablesList={tablesToReserve.map(t => t.label).sort((a, b) => a.localeCompare(b))}
          tablesList={TABLES_LIST}
          closeModal={closeReserveModal}
          onHoldStart={(token) => { myHoldTokenRef.current = token }}
          onHoldEnd={() => { myHoldTokenRef.current = null }}
          onHoldExpired={(expiredLabels) => {
            // clears local selection & shows a notice when the checkout countdown runs out
            myHoldTokenRef.current = null
            setTablesToReserve((prev) => prev.filter((t) => !expiredLabels.includes(t.label)))
            setConflictNotice('Your 10-minute hold expired before checkout completed.')
          }}
          onReservationConflict={(taken) => {
            myHoldTokenRef.current = null
            isFinalizingOrSuccessRef.current = false
            setPaymentStatus(null)
            setTablesToReserve((prev) => prev.filter((t) => !taken.includes(t.label)))
            setShowReserveModal(false)
            setConflictTables(taken)
          }}
        />
      )}

      {/* PRE-PAYMENT CONFLICT MODAL */}
      {conflictTables && !reservationSuccess && (
        <div className="fixed inset-0 z-50 flex justify-center items-center">
          <button
            type="button"
            onClick={() => setConflictTables(null)}
            className="absolute inset-0 bg-black/80 cursor-pointer"
          />
          <div className="relative z-10 bg-white rounded-xl p-6 mx-6 max-w-sm w-full flex flex-col items-center gap-y-4 text-center">
            <p className="font-bold text-lg text-roses-red">TABLES NO LONGER AVAILABLE</p>
            <p className="text-sm text-zinc-700">
              {`The following ${conflictTables.length > 1 ? 'tables were' : 'table was'} reserved by someone else before your reservation went through: `}
              <span className="font-bold">{conflictTables.join(', ')}</span>
            </p>
            <p className="text-xs italic text-zinc-500">Please try again with available tables.</p>
            <button
              type="button"
              onClick={() => setConflictTables(null)}
              className="bg-zinc-800 hover:bg-roses-green text-white font-bold text-sm px-4 py-1.5 rounded-lg cursor-pointer"
            >
              TRY AGAIN
            </button>
          </div>
        </div>
      )}

      {/* POST-PAYMENT CONFLICT MODAL */}
      {postPaymentConflict && (
        <div className="fixed inset-0 z-50 flex justify-center items-center">
          <button
            type="button"
            onClick={() => setPostPaymentConflict(null)}
            className="absolute inset-0 bg-black/80 cursor-pointer"
          />
          <div className="relative z-10 bg-white rounded-xl p-6 mx-6 max-w-sm w-full flex flex-col items-center gap-y-4 text-center">
            <p className="font-bold text-lg text-roses-red">PLEASE CONTACT US</p>
            <p className="text-sm text-zinc-700">
              {`Your payment went through, but ${
                postPaymentConflict.takenLabels.length > 1 ? 'tables' : 'table'
              } `}
              <span className="font-bold">{postPaymentConflict.takenLabels.join(', ')}</span>
              {` ${
                postPaymentConflict.takenLabels.length > 1 ? 'were' : 'was'
              } no longer available when we tried to finalize your reservation.`}
            </p>
            {/* only render the draft summary if pending data is present */}
            {postPaymentConflict.pending && (
              <div className="text-xs text-zinc-600 bg-zinc-100 rounded-md p-3 w-full text-left space-y-1">
                <p><span className="font-bold">Date:</span> {postPaymentConflict.pending.dateLabel}</p>
                <p><span className="font-bold">Name:</span> {`${postPaymentConflict.pending.guest.contactInfo.firstName} ${postPaymentConflict.pending.guest.contactInfo.lastName}`}</p>
                <p><span className="font-bold">Email:</span> {postPaymentConflict.pending.guest.contactInfo.email}</p>
                <p><span className="font-bold">Tables:</span> {postPaymentConflict.pending.guest.reservationInfo.tables.join(', ')}</p>
                <p><span className="font-bold">Amount Paid:</span> ${postPaymentConflict.pending.guest.reservationInfo.totalCost.toFixed(2)}</p>
              </div>
            )}
            <p className="text-xs italic text-zinc-500">
              Please do not pay again — call or email the restaurant with these details to reassign or refund your reservation.
            </p>
            <button
              type="button"
              onClick={() => setPostPaymentConflict(null)}
              className="bg-zinc-800 hover:bg-roses-green text-white font-bold text-sm px-4 py-1.5 rounded-lg cursor-pointer"
            >
              OK
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export default ReservationPage