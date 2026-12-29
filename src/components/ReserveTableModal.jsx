// IMPORTS
import { useState } from 'react'

// initialize firebase app
import { doc, runTransaction } from 'firebase/firestore'
import { db } from '../firebase'


// CONSTANTS
const ADULT_PRICE = 25
const CHILD_PRICE = 15



// REACT MODAL
function ReserveTableModal({ 
  upcomingSaturday, docId, totalNumber, labelsList, tablesList, closeModal, onReservationConflict,
}) {

  // default structure
  const defaultDate = {
    guests: [],
    prices: { adults: ADULT_PRICE, child: CHILD_PRICE, },
    tables: Object.fromEntries( tablesList.map((label) => [label, ""]) ),
  }      

  // form variables
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [phoneNumber, setPhoneNumber] = useState("");
  const [email, setEmail] = useState("");
  const [numAdults, setNumAdults] = useState(0);
  const [numChildren, setNumChildren] = useState(0);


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
  const [emailError, setEmailError] = useState('');


  // guests
  const handleGuestChange = (value, otherCount, setter) => {
    const digits = value.replace(/\D/g, '')
    const next = digits === '' ? 0 : Number(digits)
    if (next + otherCount <= totalNumber) setter(next)
  }


  // form validation check
  const isFormValid =
    firstName.trim() !== '' && lastName.trim() !== '' &&
    phoneNumber.length === 10 &&
    EMAIL_REGEX.test(email.trim().toLowerCase()) &&
    numAdults + numChildren === totalNumber

  // form submission
  const [submitError, setSubmitError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  async function submitTables() {
    // quits if the form is incomplete, there is no date, or a save is already running
    if (!isFormValid || !upcomingSaturday || isSubmitting) return

    setSubmitError('')
    setIsSubmitting(true)

    // for the firestore document
    const docRef = doc(db, 'RESERVATIONS', docId)
    const normalizedEmail = email.trim().toLowerCase()

    // gets the total cost for the guest
    const totalCost = numAdults * ADULT_PRICE + numChildren * CHILD_PRICE

    // builds the reservation record that will be appended to the `guests` list
    const guest = {
      contactInfo: {
        firstName: firstName.trim(), lastName: lastName.trim(), email: normalizedEmail, phoneNumber,
      },
      reservationInfo: {
        tables: [...labelsList], numAdults, numChildren, totalCost,
      },
    }

    try {
      // runTransaction reads the latest data and writes changes as one all-or-nothing step
      // if another user modifies the document mid-change, firestore automatically quits
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(docRef)
        const existing = snap.exists() ? snap.data() : defaultDate

        // starts with empty strings for all known tables, then adds any existing
        const currentTables = {
          ...Object.fromEntries(tablesList.map((label) => [label, ''])),
          ...(existing.tables ?? {}),
        }

        // checks if someone else already claimed any selected tables
        const taken = labelsList.filter((label) => Boolean(currentTables[label]))
        if (taken.length > 0) {
          // throws a tagged error to stop the transaction and trigger conflict handling
          throw new Error(`TAKEN:${taken.join(',')}`)
        }

        // marks each selected table as reserved, using the guest's email
        for (const label of labelsList) {
          currentTables[label] = normalizedEmail
        }

        // saves the updated prices, guests list, and tables to firestore
        tx.set(docRef, {
          ...existing,
          prices: existing.prices ?? { adults: ADULT_PRICE, child: CHILD_PRICE },
          guests: [...(existing.guests ?? []), guest],
          tables: currentTables,
        })
      })

      // gets the url to direct the user to to pay
      const paymentUrl = buildMxPaymentUrl({
        totalCost, firstName, lastName, email, phoneNumber, docId, labelsList,
      })

      // if complete, close the modal and signal a successful reservation
      closeModal(true)

      // redirects the current tab to MX Merchant
      if (paymentUrl) {
        window.location.assign(paymentUrl)
      }

    // if errors occurred while reserving
    } catch (err) {
      if (typeof err?.message === 'string' && err.message.startsWith('TAKEN:')) {
        // parses the conflict error into an array of taken tables
        const takenLabels = err.message.replace('TAKEN:', '').split(',').map((s) => s.trim()).filter(Boolean)
        // lets the parent page close the modal, filter out taken tables, and show a popup
        onReservationConflict?.(takenLabels)

      // network, permission, or unexpected Firestore error.
      } else {
        console.error('Failed to reserve tables:', err)
        setSubmitError('Could not complete your reservation. Please try again.')
      }

    // re-enables the submit button once the attempt finishes
    } finally {
      setIsSubmitting(false)
    }
  }

  // payment
  function buildMxPaymentUrl({ totalCost, firstName, lastName, email, phoneNumber, docId, labelsList }) {
    const baseUrl = import.meta.env.VITE_MX_PAYMENT_LINK_URL
    if (!baseUrl) return null

    const dateStr = upcomingSaturday.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' }).replace(',','')
    const tableStr = `${labelsList.length > 1 ? "Tables" : "Table"} ${labelsList.join(', ')}`
    const guestStr = `${numAdults} Adults; ${numChildren} Children`

    const params = new URLSearchParams({
      amt: totalCost.toFixed(2),
      allowPartial: '0',
      customerName: `${firstName.trim()} ${lastName.trim()}`,
      email: email.trim().toLowerCase(),
      phone: phoneNumber,
      memo: `${dateStr}\n${tableStr}\n${guestStr}`,
      showMemo: '1',
    })

    // Handle whether the base MX link already includes a query string
    const separator = baseUrl.includes('?') ? '&' : '?'
    return `${baseUrl}${separator}${params.toString()}`
  }

  
  // JSX
  return ( 
    <div className='absolute flex justify-center items-center w-screen h-screen'>

      {/* BG OVERLAY */}
      <button 
        type="button"
        onClick={() => closeModal(false)}
        className='absolute bg-black opacity-80 w-full h-full cursor-pointer' 
      />

      {/* MODAL CONTENT */}
      <div className='z-50 bg-white mx-20 w-full max-w-75 sm:max-w-100 rounded-xl'>

        {/* Information Entry */}
        <div className='flex flex-col my-7.5'>

          {/* Reservation Info */}
          <div className='flex flex-col justify-center items-center mx-5 gap-y-4'>

            {/* header */}
            <p className='font-bold text-xl'>
              {`RESERVE ${labelsList.length > 1 ? "TABLES" : "A TABLE"} (${labelsList.join(",")})`}
            </p>

            {/* DIVIDER */}
            <div className="h-px w-11/12 bg-zinc-400 shrink-0 mb-5" aria-hidden="true" />

            {/* Personal Info */}
            <div className='flex flex-col w-5/6 gap-y-5'>
              {/* name input */}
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

              {/* email input */}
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
                      if (!trimmed) { setEmailError('') } 
                      else if (!EMAIL_REGEX.test(trimmed)) { setEmailError('enter a valid email address') }
                    }}
                  />
                </div>
                {/* invalid email error message */}
                {emailError && (
                  <p className="text-xs text-roses-red px-1 mt-1 italic">{emailError}</p>
                )}
              </div>

              {/* phone number input */}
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
                    className="text-center text-sm bg-zinc-100  text-zinc-800 border border-roses-green rounded-md w-full py-1 placeholder:text-zinc-400/60 placeholder:italic"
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
              {/* header */}
              <div className='flex flex-col'>
                <p className='font-bold text-center text-roses-red'>Number of Guests</p>
                <p className='italic text-center text-xs'>{`you must have ${totalNumber} guests to reserve ${labelsList.length > 1 ? `these ${labelsList.length} tables` : "this table"}`}</p>
              </div>

              {/* selections */}
              <div className='flex flex-row w-11/12 gap-x-5'>

                {/* Adults */}
                <div className='flex flex-col w-1/2 gap-y-1.5'>
                  <p className='text-sm text-center text-black'>ADULTS</p>
                  <div className='flex flex-row justify-center items-center'>
                    {/* subtract */}
                    <button
                      type="button"
                      onClick={() => setNumAdults(numAdults > 0 ? numAdults - 1 : numAdults)}
                      className={`text-xl px-2 ${numAdults > 0 ? "text-black" : "text-zinc-300"} cursor-pointer`}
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
                      className={`text-xl px-2 ${numAdults + numChildren < totalNumber ? "text-black" : "text-zinc-300"} cursor-pointer`}
                    >
                      +
                    </button>
                  </div>
                  <p className='text-xs text-center italic'>{`$${ADULT_PRICE} / person`}</p>
                </div>

                {/* DIVIDER */}
                <div className="w-px bg-zinc-300 shrink-0" aria-hidden="true" />

                {/* Children */}
                <div className='flex flex-col w-1/2 gap-y-1.5'>
                  <p className='text-sm text-center text-black'>CHILDREN</p>
                  <div className='flex flex-row justify-center items-center'>
                    {/* subtract */}
                    <button
                      type="button"
                      onClick={() => setNumChildren(numChildren > 0 ? numChildren - 1 : numChildren)}
                      className={`text-xl px-2 ${numChildren > 0 ? "text-black" : "text-zinc-300"} cursor-pointer`}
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
                      className={`text-xl px-2 ${numChildren + numAdults < totalNumber ? "text-black" : "text-zinc-300"} cursor-pointer`}
                    >
                      +
                    </button>
                  </div>
                  <p className='text-xs text-center italic'>{`$${CHILD_PRICE} / person`}</p>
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
                  {`CONFIRM AND PAY ${isFormValid ? `($${numAdults * ADULT_PRICE + numChildren * CHILD_PRICE})` : ""}`}
                </p>
              </button>

              {/* displays an error if there was a submission error */}
              {submitError && (
                <p className="pt-5 text-xs text-roses-red text-center px-3 italic">
                  {submitError}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default ReserveTableModal