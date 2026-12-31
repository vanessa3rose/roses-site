/////////////////////////////////// IMPORTS ///////////////////////////////////
import { useEffect, useState } from 'react'


////////////////////////////////// CONSTANTS //////////////////////////////////

export const PENDING_RESERVATION_KEY = 'roses_pending_reservation'
const DEFAULT_PRICES = { adult: 25, child: 15 }


/////////////////////////////////// HELPERS ///////////////////////////////////

function formatCountdown(remainingMs) {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000))
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, '0')
  const seconds = String(totalSeconds % 60).padStart(2, '0')
  return `${minutes}:${seconds}`
}

function createHoldToken() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  }
  // last-resort fallback for insecure local-IP dev contexts
  return `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`
}


///////////////////////////////// REACT MODAL /////////////////////////////////

function ReserveTableModal({
  upcomingSaturday, docId,
  totalNumber,
  selectedTablesList, tablesList,
  closeModal,
  onReservationConflict,
  onHoldStart, onHoldEnd, onHoldExpired,
}) {


  ///////////////////////////////// VARIABLES /////////////////////////////////

  // form variables
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [phoneNumber, setPhoneNumber] = useState('')
  const [email, setEmail] = useState('')
  const [numAdults, setNumAdults] = useState(0)
  const [numChildren, setNumChildren] = useState(0)

  // iframe checkout and countdown
  const [checkoutUrl, setCheckoutUrl] = useState(null)
  const [holdExpiresAt, setHoldExpiresAt] = useState(null)
  const [remainingMs, setRemainingMs] = useState(0)
  const [holdExpired, setHoldExpired] = useState(false)


  ///////////////////////////////// FUNCTIONS /////////////////////////////////

  // phone numbers
  function formatPhoneNumber(digits) {
    const d = digits.slice(0, 10)
    if (d.length === 0) return ''
    if (d.length <= 3) return `(${d}`
    if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`
    return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`
  }

  function handlePhoneChange(e) {
    const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 10)
    setPhoneNumber(digitsOnly)
  }

  // emails
  const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  const [emailError, setEmailError] = useState('')

  // guests
  const handleGuestChange = (value, otherCount, setter) => {
    const digits = value.replace(/\D/g, '')
    const next = digits === '' ? 0 : Number(digits)
    if (next + otherCount <= totalNumber) setter(next)
  }

  // form validation check
  const isFormValid =
    firstName.trim() !== '' &&
    lastName.trim() !== '' &&
    phoneNumber.length === 10 &&
    EMAIL_REGEX.test(email.trim().toLowerCase()) &&
    numAdults + numChildren === totalNumber

  // form submission
  const [submitError, setSubmitError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  // helper to release the current hold from sessionStorage on the server
  async function releaseStoredHold() {
    const raw = sessionStorage.getItem(PENDING_RESERVATION_KEY)
    sessionStorage.removeItem(PENDING_RESERVATION_KEY)
    if (!raw) return

    const pending = JSON.parse(raw)
    if (!pending?.holdToken) return

    await fetch('/api/reservations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'release',
        docId: pending.docId,
        tablesList,
        labelsList: pending.guest?.reservationInfo?.tables ?? selectedTablesList,
        holdToken: pending.holdToken,
      }),
    })
  }

  // releases the caller's "" hold if they cancel the modal (before or during checkout)
  async function cancelAndClose() {
    try {
      await releaseStoredHold()
    } catch (err) {
      console.error('Failed to release hold:', err)
    }

    setCheckoutUrl(null)
    setHoldExpiresAt(null)
    onHoldEnd?.()
    closeModal(false)
  }

  // runs every second while the payment iframe is open so the timer stays live
  useEffect(() => {
    if (!checkoutUrl || !holdExpiresAt) return

    const tick = () => {
      // calculates the current countdown time
      const left = holdExpiresAt - Date.now()
      setRemainingMs(Math.max(0, left))

      // if the time is up
      if (left <= 0) {
        // unmounts the iframe immediately so the user cannot finish paying late
        setCheckoutUrl(null)
        setHoldExpiresAt(null)
        setHoldExpired(true)
        releaseStoredHold().catch((err) => console.error('Failed to release expired hold:', err))
        onHoldExpired?.(selectedTablesList)
      }
    }

    // runs once right away so there is no 1-second delay
    tick()
    const intervalId = setInterval(tick, 1000)
    return () => clearInterval(intervalId)
  }, [checkoutUrl, holdExpiresAt, onHoldExpired, selectedTablesList])

  // payment URL builder
  function buildMxPaymentUrl({ totalCost, firstName, lastName, email, phoneNumber, selectedTablesList }) {
    // gets the link, taken from the MX merchant setup
    const baseUrl = import.meta.env.VITE_MX_PAYMENT_LINK_URL
    if (!baseUrl) return null

    // formats the memo message for the payment modal
    const dateStr = upcomingSaturday
      .toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' })
      .replace(',', '')
    const tableStr = `${selectedTablesList.length > 1 ? 'Tables' : 'Table'} ${selectedTablesList.join(', ')}`
    const guestStr = `${numAdults} ${numAdults > 1 ? 'Adults' : 'Adult'}; ${numChildren} ${numChildren > 1 ? 'Children' : 'Child'}`

    // parameters for the payment modal
    const params = new URLSearchParams({
      amt: totalCost.toFixed(2),
      allowPartial: '0',
      customerName: `${firstName.trim()} ${lastName.trim()}`,
      email: email.trim().toLowerCase(),
      cell: phoneNumber,
      memo: `${dateStr}\n${tableStr}\n${guestStr}`,
      showMemo: '1',
    })

    // formats and returns the URL
    const separator = baseUrl.includes('?') ? '&' : '?'
    return `${baseUrl}${separator}${params.toString()}`
  }

  // submits the selected table reservation
  async function submitTables() {
    if (!isFormValid || !upcomingSaturday || isSubmitting) return

    // resets the error and submission messages
    setSubmitError('')
    setHoldExpired(false)
    setIsSubmitting(true)

    // sets up the payment modal
    const normalizedEmail = email.trim().toLowerCase()
    const totalCost = numAdults * DEFAULT_PRICES.adult + numChildren * DEFAULT_PRICES.child
    const paymentUrl = buildMxPaymentUrl({
      totalCost,
      firstName,
      lastName,
      email: normalizedEmail,
      phoneNumber,
      selectedTablesList,
    })

    // error with the payment URL
    if (!paymentUrl) {
      setSubmitError('Payment link is not available right now. Please try again later.')
      setIsSubmitting(false)
      return
    }

    // registers this hold token before the request so onSnapshot ignores our own hold
    const holdToken = createHoldToken()
    onHoldStart?.(holdToken)

    // compiles the guest's reservation info
    const guest = {
      contactInfo: {
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: normalizedEmail,
        phoneNumber,
      },
      reservationInfo: {
        tables: [...selectedTablesList],
        numAdults,
        numChildren,
        totalCost,
      },
    }

    try {
      // makes the reservation
      const response = await fetch('/api/reservations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'hold',
          docId,
          tablesList,
          labelsList: selectedTablesList,
          prices: DEFAULT_PRICES,
          holdToken,
        }),
      })

      // error
      if (response.status === 409) {
        const data = await response.json().catch(() => ({}))
        onHoldEnd?.()
        setIsSubmitting(false)
        onReservationConflict?.(data.takenLabels ?? selectedTablesList)
        return
      }

      // success
      if (!response.ok) {
        throw new Error(`Hold failed with status ${response.status}`)
      }

      const holdData = await response.json().catch(() => ({}))
      const expiresAt = typeof holdData.expiresAt === 'number' ? holdData.expiresAt : null

      // stores the UTC expiresAt time so return handling can block confirmation after the hold expires
      sessionStorage.setItem(
        PENDING_RESERVATION_KEY,
        JSON.stringify({
          docId,
          holdToken,
          expiresAt,
          dateLabel: upcomingSaturday
            .toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
            .replace(',', '.'),
          prices: DEFAULT_PRICES,
          guest,
        })
      )

      // switches the modal into embedded checkout mode instead of leaving the page
      setHoldExpiresAt(expiresAt)
      setRemainingMs(expiresAt ? Math.max(0, expiresAt - Date.now()) : 0)
      setCheckoutUrl(paymentUrl)
      setIsSubmitting(false)

    // catches any errors
    } catch (err) {
      console.error('Failed to hold tables:', err)
      onHoldEnd?.()
      setSubmitError('Could not start checkout. Please try again.')
      setIsSubmitting(false)
    }
  }


  //////////////////////////////////// JSX ////////////////////////////////////

  return (
    <div className='fixed inset-0 z-50 flex justify-center items-center w-full h-full'>

      {/* BG OVERLAY */}
      <button
        type="button"
        onClick={cancelAndClose}
        className='absolute bg-black opacity-80 w-full h-full cursor-pointer'
      />

      {/* MODAL CONTENT */}
      <div className={`relative z-50 bg-white mx-4 sm:mx-10 w-full ${checkoutUrl ? 'max-w-85 sm:max-w-100 md:max-w-115' : 'max-w-75 sm:max-w-100'} rounded-xl overflow-hidden`}>
        {holdExpired ? (
          // error message once the hold expires, as the iframe is already removed
          <div className='flex flex-col items-center gap-y-4 p-6 text-center'>
            <p className='font-bold text-lg text-roses-red'>HOLD EXPIRED</p>
            <div className='flex flex-col items-center gap-y-0 text-center'>
              <p className='text-sm text-zinc-700'>
                Your 10-minute hold ended before checkout finished.
              </p>
              <p className='text-sm text-zinc-700'>
                Your tables have been released.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                onHoldEnd?.()
                closeModal(false)
              }}
              className='bg-zinc-800 hover:bg-roses-green text-white font-bold text-sm px-4 py-1.5 rounded-lg cursor-pointer'
            >
              BACK TO TABLES
            </button>
          </div>
        
        ) : checkoutUrl ? (
          // embedded MX Merchant payment view with live countdown
          <div className='flex flex-col justify-center items-center p-4 sm:p-5 gap-y-3'>
            {/* header */}
            <div className='flex flex-col w-full px-5 sm:flex-row items-center justify-between gap-3 border-b border-zinc-200 pb-3 shrink-0'>
              <div>
                <p className='font-bold text-base text-zinc-900'>
                  COMPLETE PAYMENT
                </p>
                <p className='text-xs text-emerald-700 font-semibold'>
                  {`Hold expires in ${formatCountdown(remainingMs)}`}
                </p>
              </div>
              <button
                type="button"
                onClick={cancelAndClose}
                className='text-xs font-bold text-zinc-700 hover:text-roses-red border border-zinc-300 rounded-lg px-3 py-1.5 cursor-pointer shrink-0'
              >
                CANCEL & RELEASE
              </button>
            </div>

            {/* payment page content */}
            <div className="relative w-full h-108 sm:h-121.5 md:h-135 overflow-hidden">
              <iframe
                src={checkoutUrl}
                title="MX Merchant Payment Checkout"
                className="w-[125%] h-135 origin-top-left scale-80 sm:w-[111.11%] sm:scale-90 md:w-full md:scale-100 border-0"
              />
            </div>
          </div>

        ) : (
          // original reservation form view
          <div className='flex flex-col my-7.5'>
            <div className='flex flex-col justify-center items-center mx-5 gap-y-4'>
              <p className='font-bold text-xl'>
                {`RESERVE ${selectedTablesList.length > 1 ? 'TABLES' : 'A TABLE'} (${selectedTablesList.join(',')})`}
              </p>

              {/* DIVIDER */}
              <div className="h-px w-11/12 bg-zinc-400 shrink-0 mb-5" aria-hidden="true" />

              {/* Personal Info */}
              <div className='flex flex-col w-5/6 gap-y-5'>
                {/* name */}
                <div className='flex flex-col'>
                  <p className='font-bold text-left text-roses-green px-1'>Name</p>
                  <div className='flex flex-row w-full gap-x-3 justify-center items-center px-1.5'>
                    <input
                      id="first"
                      type="text"
                      autoComplete="given-name"
                      aria-label="First name"
                      className='text-center text-sm bg-zinc-100 text-zinc-800 border border-roses-green rounded-md max-w-1/2 py-1 placeholder:text-zinc-400/60 placeholder:italic'
                      placeholder='first name'
                      value={firstName}
                      onChange={(e) => setFirstName(e.target.value)}
                    />
                    <input
                      id="last"
                      type="text"
                      autoComplete="family-name"
                      aria-label="Last name"
                      className='text-center text-sm bg-zinc-100 text-zinc-800 border border-roses-green rounded-md max-w-1/2 py-1 placeholder:text-zinc-400/60 placeholder:italic'
                      placeholder='last name'
                      value={lastName}
                      onChange={(e) => setLastName(e.target.value)}
                    />
                  </div>
                </div>

                {/* email */}
                <div className='flex flex-col'>
                  <label htmlFor="email" className="font-bold text-left text-roses-green px-1">
                    Email
                  </label>
                  <div className="flex flex-row w-full gap-x-3">
                    <input
                      id="email"
                      type="email"
                      autoComplete="email"
                      spellCheck={false}
                      className="text-center text-sm bg-zinc-100 text-zinc-800 border border-roses-green rounded-md w-full py-1 placeholder:text-zinc-400/60 placeholder:italic"
                      placeholder="example@example.com"
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value)
                        if (emailError) setEmailError('')
                      }}
                      onBlur={() => {
                        const trimmed = email.trim().toLowerCase()
                        setEmail(trimmed)
                        if (!trimmed) setEmailError('')
                        else if (!EMAIL_REGEX.test(trimmed)) setEmailError('enter a valid email address')
                      }}
                    />
                  </div>
                  {emailError && (
                    <p className="text-xs text-roses-red px-1 mt-1 italic">{emailError}</p>
                  )}
                </div>

                {/* phone number */}
                <div className='flex flex-col'>
                  <label htmlFor="phone" className="font-bold text-left text-roses-green px-1">
                    Phone Number
                  </label>
                  <div className="flex flex-row w-full gap-x-3">
                    <input
                      id="phone"
                      type="tel"
                      inputMode="numeric"
                      autoComplete="tel-national"
                      className="text-center text-sm bg-zinc-100 text-zinc-800 border border-roses-green rounded-md w-full py-1 placeholder:text-zinc-400/60 placeholder:italic"
                      placeholder="(000) 000-0000"
                      value={formatPhoneNumber(phoneNumber)}
                      onChange={handlePhoneChange}
                    />
                  </div>
                </div>
              </div>

              {/* DIVIDER */}
              <div className="h-px w-11/12 bg-zinc-400 shrink-0 mt-8 mb-5" aria-hidden="true" />

              {/* Guest Info */}
              <div className='flex flex-col justify-center items-center w-5/6 gap-y-5'>
                <div className='flex flex-col'>
                  <p className='font-bold text-center text-roses-red'>Number of Guests</p>
                  <p className='italic text-center text-xs'>
                    {`you must have ${totalNumber} guests to reserve ${selectedTablesList.length > 1 ? `these ${selectedTablesList.length} tables` : 'this table'}`}
                  </p>
                </div>

                <div className='flex flex-row w-11/12 gap-x-5'>
                  {/* Adults */}
                  <div className='flex flex-col w-1/2 gap-y-1.5'>
                    <p className='text-sm text-center text-black'>ADULTS</p>
                    <div className='flex flex-row justify-center items-center'>
                      {/* remove */}
                      <button
                        type="button"
                        onClick={() => setNumAdults(numAdults > 0 ? numAdults - 1 : numAdults)}
                        className={`text-xl px-2 ${numAdults > 0 ? 'text-black' : 'text-zinc-300'} cursor-pointer`}
                      >
                        -
                      </button>
                      {/* manual entry */}
                      <input
                        className='text-center text-sm bg-zinc-100 text-roses-red border border-roses-red rounded-md w-1/3 py-1 placeholder:text-zinc-400/60 placeholder:italic'
                        placeholder='0'
                        value={numAdults}
                        onChange={(e) => handleGuestChange(e.target.value, numChildren, setNumAdults)}
                      />
                      {/* add */}
                      <button
                        type="button"
                        onClick={() => setNumAdults(numAdults + numChildren < totalNumber ? numAdults + 1 : numAdults)}
                        className={`text-xl px-2 ${numAdults + numChildren < totalNumber ? 'text-black' : 'text-zinc-300'} cursor-pointer`}
                      >
                        +
                      </button>
                    </div>
                    <p className='text-xs text-center italic'>{`$${DEFAULT_PRICES.adult} / person`}</p>
                  </div>

                  <div className="w-px bg-zinc-300 shrink-0" aria-hidden="true" />

                  {/* Children */}
                  <div className='flex flex-col w-1/2 gap-y-1.5'>
                    <p className='text-sm text-center text-black'>CHILDREN</p>
                    <div className='flex flex-row justify-center items-center'>
                      {/* remove */}
                      <button
                        type="button"
                        onClick={() => setNumChildren(numChildren > 0 ? numChildren - 1 : numChildren)}
                        className={`text-xl px-2 ${numChildren > 0 ? 'text-black' : 'text-zinc-300'} cursor-pointer`}
                      >
                        -
                      </button>
                      {/* manual entry */}
                      <input
                        className='text-center text-sm bg-zinc-100 text-roses-red border border-roses-red rounded-md w-1/3 py-1 placeholder:text-zinc-400/60 placeholder:italic'
                        placeholder='0'
                        value={numChildren}
                        onChange={(e) => handleGuestChange(e.target.value, numAdults, setNumChildren)}
                      />
                      {/* add */}
                      <button
                        type="button"
                        onClick={() => setNumChildren(numChildren + numAdults < totalNumber ? numChildren + 1 : numChildren)}
                        className={`text-xl px-2 ${numChildren + numAdults < totalNumber ? 'text-black' : 'text-zinc-300'} cursor-pointer`}
                      >
                        +
                      </button>
                    </div>
                    <p className='text-xs text-center italic'>{`$${DEFAULT_PRICES.child} / person`}</p>
                  </div>
                </div>
              </div>

              {/* DIVIDER */}
              <div className="h-px w-11/12 bg-zinc-400 shrink-0 mt-5 mb-2" aria-hidden="true" />

              {/* Submission */}
              <div className='flex flex-col w-full justify-end items-center px-5'>
                {/* button */}
                <button
                  type="button"
                  disabled={!isFormValid || isSubmitting}
                  onClick={() => (isFormValid ? submitTables() : null)}
                  className={`${
                    isFormValid && !isSubmitting
                      ? 'bg-zinc-800 hover:bg-roses-green cursor-pointer'
                      : 'bg-zinc-200 cursor-not-allowed'
                  } rounded-lg px-3 py-1`}
                >
                  <p className='font-bold text-white text-sm'>
                    {isSubmitting
                      ? 'HOLDING TABLES...'
                      : `CONFIRM AND PAY ${isFormValid ? `($${numAdults * DEFAULT_PRICES.adult + numChildren * DEFAULT_PRICES.child})` : ''}`}
                  </p>
                </button>

                {/* error message */}
                {submitError ? (
                  <p className="pt-5 text-xs text-roses-red text-center px-3 italic">
                    {submitError}
                  </p>
                ) : isFormValid && (
                  <p className="pt-2 leading-4 text-xs text-zinc-500 text-center italic">
                    Your reservation will be held for 10 minutes while awaiting payment.
                  </p>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export default ReserveTableModal