// IMPORTS
import { useEffect, useRef, useState } from 'react'
import ReserveTableModal from '../components/ReserveTableModal'

// initialize firebase app
import { doc, onSnapshot } from 'firebase/firestore'
import { db } from '../firebase'


// CONSTANTS
const TABLES_LIST = ["A", "B", "C", "D", "E", "F", "G", "H", ]
const START_TIME = 18 // 6PM ET

// DATE FUNCTIONS 
function getUpcomingSaturday() {
  const etNow = new Date(
    new Date().toLocaleString('en-US', { timeZone: 'America/New_York' })
  )
  const day = etNow.getDay()
  const hour = etNow.getHours() + etNow.getMinutes() / 60
  const offset = day === 6 ? (hour < START_TIME ? 0 : 7) : 6 - day
  return new Date(etNow.getFullYear(), etNow.getMonth(), etNow.getDate() + offset)
}

function formatDateId(date) {
  const yyyy = date.getFullYear()
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}


// TEMPLATES
function Table({ className = '', label, reserved }) {
  return (
    <div className={`m-0.5 sm:m-1 flex items-center justify-center shrink-0 rounded-sm ${className} ${reserved ? 'bg-rose-200' : 'bg-taupe-700'}`}>
      <p className="text-white font-bold text-xs sm:text-sm md:text-base">{label}</p>
    </div>
  )
}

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


// PAYMENT SUCCESS
function getPaidStatusFromQuery() {
  if (typeof window === 'undefined') return null
  const paidParam = new URLSearchParams(window.location.search).get('paid')
  if (paidParam === 'true') return true
  if (paidParam === 'false') return false
  return null
}



// REACT PAGE
function ReservationPage() {

  // uses date functions to get date info
  const upcomingSaturday = getUpcomingSaturday()
  const reservationDocId = formatDateId(upcomingSaturday)

  // useStates
  const [reservedTables, setReservedTables] = useState({})
  const [conflictNotice, setConflictNotice] = useState('')
  const [showReserveModal, setShowReserveModal] = useState(false);
  const [tablesToReserve, setTablesToReserve] = useState([]);
  const [conflictTables, setConflictTables] = useState(null);
  const [reservationSuccess, setReservationSuccess] = useState(false);

  // tables selected to reserve
  const tablesToReserveRef = useRef(tablesToReserve)
  useEffect(() => {
    tablesToReserveRef.current = tablesToReserve
  }, [tablesToReserve])

  function isTableReserved(label) {
    return Boolean(reservedTables[label])
  }

  // selecting tables
  function toggleTable(table) {
    if (isTableReserved(table.label)) return
    setConflictNotice('')
    setReservationSuccess(false)
    setConflictTables(null)
    setPaymentStatus(null)
    setTablesToReserve((prev) => {
      const exists = prev.some((t) => t.label === table.label)
      if (exists) return prev.filter((t) => t.label !== table.label)
      return [...prev, table]
    })
  }
  
  // reservation modal
  const showModalRef = useRef(showReserveModal)
  const reservationSuccessRef = useRef(reservationSuccess)

  useEffect(() => {
    showModalRef.current = showReserveModal
  }, [showReserveModal])

  useEffect(() => {
    reservationSuccessRef.current = reservationSuccess
  }, [reservationSuccess])

  // closing the modal to reserve tables
  function closeReserveModal(isSuccess = false) {
    const success = Boolean(isSuccess)
    reservationSuccessRef.current = success
    setReservationSuccess(success)
    setTablesToReserve([])
    setShowReserveModal(false)
  }
  
  // updates automatically and catches tables taken by other guests
  useEffect(() => {
    const docRef = doc(db, 'RESERVATIONS', reservationDocId)

    // onSnapshot fires immediately with current data, then again whenever the doc changes
    const unsubscribe = onSnapshot(
      docRef,
      (snap) => {
        // reads the latest reserved tables
        const nextReserved = snap.exists() ? (snap.data().tables ?? {}) : {}
        setReservedTables(nextReserved)

        // reads the latest pending selection from the ref
        const pending = tablesToReserveRef.current
        // finds any tables the user selected that are now marked as reserved
        const takenLabels = pending.filter((t) => Boolean(nextReserved[t.label])).map((t) => t.label)

        if (takenLabels.length > 0) {
          // removes the newly reserved tables so only still-available selections remain
          setTablesToReserve(pending.filter((t) => !nextReserved[t.label]))

          // ignores conflicts triggered by the user's own just-completed reservation
          if (!reservationSuccessRef.current) {
            // if the user was inside the modal, close it and show the conflict popup
            if (showModalRef.current) {
              setShowReserveModal(false)
              setConflictTables(takenLabels)
            // otherwise, issue the conflict notice as a banner in the top row of the page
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

      // display listener errors (like denied Firestore rules) in the console
      (err) => {
        console.error('Live reservation listener error:', err)
      }
    )

    // stops listening when the component unmounts or the reservation date changes
    return () => unsubscribe()
  }, [reservationDocId])


  // checking payments
  const [paymentStatus, setPaymentStatus] = useState(() => getPaidStatusFromQuery())

  useEffect(() => {
    const status = getPaidStatusFromQuery()
    if (status === null) return

    setPaymentStatus(status)
    if (status === true) {
      setReservationSuccess(true)
      reservationSuccessRef.current = true
    }

    // strips ?paid=... from the URL without reloading the page
    const url = new URL(window.location.href)
    url.searchParams.delete('paid')
    window.history.replaceState({}, '', url.pathname + url.search + url.hash)
  }, [])



  // JSX
  return (
    <div className='flex justify-center items-center w-screen h-screen'>

      {/* LAYOUT */}
      <div className='flex flex-col w-full h-full justify-center items-center bg-taupe-700'>

        {/* top row */}
        <div className='flex flex-col xl:w-3/4 lg:w-3/4 md:w-3/4 sm:w-5/6 w-11/12 pt-4 pb-2 justify-center items-center'>
          <p className='text-white italic'>
            select all the tables you would like to reserve
          </p>
          {/* success or failure notice */}
          {paymentStatus === true ? (
            <p className="text-emerald-200 pt-2 leading-4 font-bold font-stretch-125% text-[11px]">
              PAYMENT RECEIVED. YOU WILL RECEIVE AN EMAIL CONFIRMING YOUR RESERVATION SHORTLY.
            </p>
          ) : paymentStatus === false ? (
            <p className="text-rose-300 pt-2 leading-4 font-bold font-stretch-125% text-[11px]">
              PAYMENT DID NOT GO THROUGH. PLEASE TRY RESERVING AGAIN.
            </p>
          ) : (
            <p className='text-rose-300 pt-2 leading-4 font-bold font-stretch-125% text-[11px]'>
              {conflictNotice.toUpperCase()}
            </p>
          )}
        </div>

        {/* table setup */}
        <div className='flex flex-col xl:w-3/4 lg:w-3/4 md:w-3/4 sm:w-5/6 w-11/12 h-11/12 bg-white border-2 border-taupe-900 justify-center items-center'>

          {/* top 1/3 */}
          <div className='flex flex-row justify-center items-center h-1/3 w-full'>

            {/* bump-in */}
            <div className='flex flex-row justify-center items-center h-full w-1/3'>
              <button 
                type="button"
                disabled={isTableReserved(TABLES_LIST[0])}
                onClick={() => toggleTable({ label: TABLES_LIST[0], number: 4 })}
                className={`flex flex-col justify-center items-center ${tablesToReserve.some(table => table.label === TABLES_LIST[0]) && "bg-emerald-200"} ${!isTableReserved(TABLES_LIST[0]) && "hover:bg-zinc-200 cursor-pointer"} rounded-xl p-2`}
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

            <div className='flex flex-1 h-full bg-zinc-300'/>
          </div>

          {/* middle 1/3 */}
          <div className='flex flex-row justify-center items-center h-1/3 w-full'>
              
            {/* 3 double tables */}
            <div className='flex flex-col h-2/3 w-1/3 justify-center items-center gap-y-1'>
              <button 
                type="button"
                disabled={isTableReserved(TABLES_LIST[1])}
                onClick={() => toggleTable({ label: TABLES_LIST[1], number: 2 })}
                className={`flex flex-row justify-center items-center h-1/3 ${tablesToReserve.some(table => table.label === TABLES_LIST[1]) && "bg-emerald-200"} ${!isTableReserved(TABLES_LIST[1]) && "hover:bg-zinc-200 cursor-pointer"} rounded-xl px-2 py-1`}
              >
                <Person rotation={270} reserved={isTableReserved(TABLES_LIST[1])} />
                <Table className="w-6 h-6 sm:w-6.75 sm:h-6.75 md:w-7.5 md:h-7.5" label={TABLES_LIST[1]} reserved={isTableReserved(TABLES_LIST[1])} />
                <Person rotation={90} reserved={isTableReserved(TABLES_LIST[1])} />
              </button>
              <button 
                type="button"
                disabled={isTableReserved(TABLES_LIST[2])}
                onClick={() => toggleTable({ label: TABLES_LIST[2], number: 2 })}
                className={`flex flex-row justify-center items-center h-1/3 ${tablesToReserve.some(table => table.label === TABLES_LIST[2]) && "bg-emerald-200"} ${!isTableReserved(TABLES_LIST[2]) && "hover:bg-zinc-200 cursor-pointer"} rounded-xl px-2 py-1`}
              >
                <Person rotation={270} reserved={isTableReserved(TABLES_LIST[2])} />
                <Table className="w-6 h-6 sm:w-6.75 sm:h-6.75 md:w-7.5 md:h-7.5" label={TABLES_LIST[2]} reserved={isTableReserved(TABLES_LIST[2])} />
                <Person rotation={90} reserved={isTableReserved(TABLES_LIST[2])} />
              </button>
              <button 
                type="button"
                disabled={isTableReserved(TABLES_LIST[3])}
                onClick={() => toggleTable({ label: TABLES_LIST[3], number: 2 })}
                className={`flex flex-row justify-center items-center h-1/3 ${tablesToReserve.some(table => table.label === TABLES_LIST[3]) && "bg-emerald-200"} ${!isTableReserved(TABLES_LIST[3]) && "hover:bg-zinc-200 cursor-pointer"} rounded-xl px-2 py-1`}
              >
                <Person rotation={270} reserved={isTableReserved(TABLES_LIST[3])} />
                <Table className="w-6 h-6 sm:w-6.75 sm:h-6.75 md:w-7.5 md:h-7.5" label={TABLES_LIST[3]} reserved={isTableReserved(TABLES_LIST[3])} />
                <Person rotation={90} reserved={isTableReserved(TABLES_LIST[3])} />
              </button>
            </div>

            {/* 6-top */}
            <div className='flex flex-col justify-center items-center h-full w-1/3 md:w-1/4 lg:w-1/5 xl:w-1/5'>
              <button
                type="button"
                disabled={isTableReserved(TABLES_LIST[4])}
                onClick={() => toggleTable({ label: TABLES_LIST[4], number: 6 })}
                className={`flex flex-col justify-center items-center ${tablesToReserve.some(table => table.label === TABLES_LIST[4]) && "bg-emerald-200"} ${!isTableReserved(TABLES_LIST[4]) && "hover:bg-zinc-200 cursor-pointer"} rounded-xl p-2`}
              >
                <Person rotation={0} reserved={isTableReserved(TABLES_LIST[4])} />
                <div className='flex flex-row justify-center items-center'>
                  <div className='flex flex-col gap-y-0.5 sm:gap-y-0.75 md:gap-y-1'>
                    <Person rotation={270} reserved={isTableReserved(TABLES_LIST[4])} />
                    <Person rotation={270} reserved={isTableReserved(TABLES_LIST[4])}/>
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

            <div className='flex flex-1 h-full bg-zinc-300'/>
          </div>

          {/* bottom 1/3 */}
          <div className='flex flex-row justify-center items-center h-1/3 w-full'>

            {/* long bench */}
            <div className='flex flex-row justify-center items-center gap-x-0.5 md:gap-x-1 w-5/12 md:w-1/3 h-full'>

              {/* 5-top */}
              <button 
                type="button"
                disabled={isTableReserved(TABLES_LIST[5])}
                onClick={() => toggleTable({ label: TABLES_LIST[5], number: 5 })}
                className={`flex flex-col justify-center items-center ${tablesToReserve.some(table => table.label === TABLES_LIST[5]) && "bg-emerald-200"} ${!isTableReserved(TABLES_LIST[5]) && "hover:bg-zinc-200 cursor-pointer"} rounded-xl px-1 py-2`}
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
                className={`flex flex-col justify-center items-center ${tablesToReserve.some(table => table.label === TABLES_LIST[6]) && "bg-emerald-200"} ${!isTableReserved(TABLES_LIST[6]) && "hover:bg-zinc-200 cursor-pointer"} rounded-xl px-1 py-2`}
              >
                <div className='flex flex-col justify-center items-center'>
                  <Person rotation={0} reserved={isTableReserved(TABLES_LIST[6])} />
                  <Table className="w-6 h-6 sm:w-6.75 sm:h-6.75 md:w-7.5 md:h-7.5" label={TABLES_LIST[6]} reserved={isTableReserved(TABLES_LIST[6])} />
                  <Person rotation={180} reserved={isTableReserved(TABLES_LIST[6])} />
                </div>
              </button>
            </div>

            {/* window bench */}
            <div className='flex flex-col justify-end items-center h-full w-1/3'>
              <button 
                type="button"
                disabled={isTableReserved(TABLES_LIST[7])}
                onClick={() => toggleTable({ label: TABLES_LIST[7], number: 4 })}
                className={`flex flex-col ${tablesToReserve.some(table => table.label === TABLES_LIST[7]) && "bg-emerald-200"} ${!isTableReserved(TABLES_LIST[7]) && "hover:bg-zinc-200 cursor-pointer"} rounded-xl p-2 mb-0.5`}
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

            <div className='flex flex-1 h-full xl:bg-zinc-300 lg:bg-zinc-300 md:bg-zinc-300'/>
          </div>
        </div>

        {/* bottom row */}
        <div className='flex xl:w-3/4 lg:w-3/4 md:w-3/4 sm:w-5/6 w-11/12 py-2 justify-between items-center'>
          {/* current reservation date */}
          <p className='text-white font-bold'>
            {upcomingSaturday.toLocaleDateString('en-US', {
              weekday: 'short', month: 'short', day: 'numeric', year: 'numeric'
            }).replace(',', '.').toUpperCase()}
          </p>
          {/* reservation button */}
          <button
            type="button"
            disabled={tablesToReserve.length === 0}
            onClick={() => {
              reservationSuccessRef.current = false
              setReservationSuccess(false)
              setConflictTables(null)
              setShowReserveModal(true)
            }}
            className={`${tablesToReserve.length > 0 ? "bg-roses-red cursor-pointer" : "bg-taupe-300 cursor-not-allowed"} px-4 py-1 rounded-lg`}
          >
            <p className='text-white font-bold'>RESERVE NOW</p>
          </button>
        </div>
      </div>
      

      {/* RESERVATION MODAL */}
      {(showReserveModal) && (
        <ReserveTableModal
          upcomingSaturday={upcomingSaturday}
          docId={reservationDocId}
          totalNumber={tablesToReserve.reduce((acc, t) => acc + t.number, 0)}
          labelsList={tablesToReserve.map(table => table.label).sort((a,b) => a.localeCompare(b))}
          tablesList={TABLES_LIST}
          closeModal={closeReserveModal}
          onReservationConflict={(taken) => {
            setReservationSuccess(false)
            setTablesToReserve((prev) => prev.filter((t) => !taken.includes(t.label)))
            setShowReserveModal(false)
            setConflictTables(taken)
          }}
        />
      )}

      {/* FAILURE MODAL */}
      {(conflictTables && !reservationSuccess) && (
        <div className="fixed inset-0 z-50 flex justify-center items-center">
          <button
            type="button"
            onClick={() => setConflictTables(null)}
            className="absolute inset-0 bg-black/80 cursor-pointer"
          />
          <div className="relative z-10 bg-white rounded-xl p-6 mx-6 max-w-sm w-full flex flex-col items-center gap-y-4 text-center">
            <p className="font-bold text-lg text-roses-red">
              {`TABLES NO LONGER AVAILABLE`}
            </p>
            <p className="text-sm text-zinc-700">
              {`The following ${conflictTables.length > 1 ? 'tables were' : 'table was'} reserved by someone else before your reservation went through: `}
              <span className="font-bold">{conflictTables.join(', ')}</span>
            </p>
            <p className="text-xs italic text-zinc-500">
              Please try again with available tables.
            </p>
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
    </div>
  )
}

export default ReservationPage