/////////////////////////////////// IMPORTS ///////////////////////////////////
import { cert, getApps, initializeApp } from 'firebase-admin/app'
import { FieldPath, FieldValue, getFirestore } from 'firebase-admin/firestore'


////////////////////////////////// CONSTANTS //////////////////////////////////

// 10 min timer (in UTC) before a pending ("") hold expires
const HOLD_TTL_MS = 10 * 60 * 1000
const DEFAULT_PRICES = { adult: 25, child: 15 }


/////////////////////////////////// HELPERS ///////////////////////////////////

// uses vercel's secret JSON to initialize fb admin once per cold start
function getAdminDb() {
  if (!getApps().length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
    if (!raw) throw new Error('Missing FIREBASE_SERVICE_ACCOUNT_JSON')
    initializeApp({ credential: cert(JSON.parse(raw)) })
  }
  return getFirestore()
}

// normalizes tables & collects expired hold labels so they can be removed
function normalizeTablesAndHolds(data, tablesList, nowMs) {

  // default values for a fb RESERVATIONS doc
  const expiredLabels = []
  const holds = { ...(data.holds ?? {}) }
  const tables = {
    ...Object.fromEntries(tablesList.map((label) => [label, null])),
    ...(data.tables ?? {}),
  }

  // loops over the hold objects
  for (const [label, hold] of Object.entries(holds)) {
    // gets the numerical value of the ms a hold expires at
    const expiresMs =
      typeof hold?.expiresAt === 'number'
        ? hold.expiresAt
        : typeof hold?.expiresAt?.toMillis === 'function'
          ? hold.expiresAt.toMillis()
          : null

    // if the expiration doesn't exist, or the expiration already occurred
    if (!expiresMs || expiresMs <= nowMs) {
      // marks it as expired, deletes the hold, and resets the table label
      expiredLabels.push(label)
      delete holds[label]
      if (tables[label] === '') tables[label] = null
    }
  }

  // returns the updated values as an object
  return { tables, holds, expiredLabels }
}

// removes deleted keys from the nested 'holds' map
function applyHoldUpdates(tx, docRef, { tables, holds, deletedLabels, extraSet = null }) {

  // merges additional top-level fields first and ensures the doc exists
  if (extraSet) tx.set(docRef, extraSet, { merge: true })

  // replaces the 'tables' map with its normalized state
  const updatePayload = { tables }
  // writes each active hold directly to its nested path: holds -> [label]
  for (const [label, hold] of Object.entries(holds)) {
    updatePayload[new FieldPath('holds', label)] = hold
  }

  // deletes expired/released/confirmed keys from inside the nested 'holds' map
  for (const label of deletedLabels) {
    updatePayload[new FieldPath('holds', label)] = FieldValue.delete()
  }

  // applies the nested map updates & deletions with the transaction
  tx.update(docRef, updatePayload)
}

// returns true if a table is confirmed or held
function isOccupied(label, tables, holds, nowMs) {

  // gets the current email (or empty string) stored for the label
  const val = tables[label]
  // occupied if a non-empty string is stored
  if (typeof val === 'string' && val.trim().length > 0) return true

  // gets the current hold map for the label
  const hold = holds[label]
  // not occupied if a hold doesn't exist, as we know there is no email yet
  if (!hold) return false

  // gets the numerical value of the ms a hold expires at
  const expiresMs =
    typeof hold.expiresAt === 'number'
      ? hold.expiresAt
      : typeof hold.expiresAt?.toMillis === 'function'
        ? hold.expiresAt.toMillis()
        : 0

  // occupied if the expiration date hasn't happened yet
  return expiresMs > nowMs
}


/////////////////////////////////// HANDLER ///////////////////////////////////

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  // reservation payload check
  const { action, docId, tablesList = [], labelsList = [], guest, prices, holdToken } = req.body ?? {}
  if (!docId || !Array.isArray(labelsList) || labelsList.length === 0) {
    return res.status(400).json({ error: 'Invalid reservation payload' })
  }

  try {
    const adminDb = getAdminDb()
    const docRef = adminDb.collection('RESERVATIONS').doc(docId)
    const nowMs = Date.now()

    // cleans up expired holds
    if (action === 'cleanup') {
      await adminDb.runTransaction(async (tx) => {
        // nothing to clean up if the docSnap doesn't exist
        const snap = await tx.get(docRef)
        if (!snap.exists) return

        // gets the updated table and hold data
        const existing = snap.data()
        const { tables, holds, expiredLabels } = normalizeTablesAndHolds(existing, tablesList, nowMs)

        // quits if there are no expired holds
        if (expiredLabels.length === 0) return
        // updates them if there are expired holds
        applyHoldUpdates(tx, docRef, { tables, holds, deletedLabels: expiredLabels })
      })

      // success
      return res.status(200).json({ ok: true })
    }

    // holds a table that is to be paid for as "" under the tables map, before opening the iframe checkout
    if (action === 'hold') {
      if (!holdToken) return res.status(400).json({ error: 'Missing holdToken' })

      // calculates the hold expiration time
      const expiresAt = nowMs + HOLD_TTL_MS
      const result = await adminDb.runTransaction(async (tx) => {

        // gets the updated fb document data
        const snap = await tx.get(docRef)
        const existing = snap.exists ? snap.data() : {}
        const { tables, holds, expiredLabels } = normalizeTablesAndHolds(existing, tablesList, nowMs)

        // gets the list of currently occupied (not null) tables
        const takenLabels = labelsList.filter((label) => isOccupied(label, tables, holds, nowMs))
        if (takenLabels.length > 0) {
          if (expiredLabels.length > 0) {
            // updates them if there are expired holds
            applyHoldUpdates(tx, docRef, { tables, holds, deletedLabels: expiredLabels })
          }

          // there is a conflict if tables have been taken since attempting a reservation
          return { conflict: true, takenLabels }
        }

        // stores the new holds, and when they expire
        const nextHolds = { ...holds }
        for (const label of labelsList) {
          tables[label] = ''
          nextHolds[label] = { token: holdToken, expiresAt }
        }

        // sets a new doc if it doesn't exist
        if (!snap.exists) {
          tx.set(docRef, {
            prices: prices ?? DEFAULT_PRICES,
            guests: [],
            tables,
            holds: nextHolds,
          })
        // updates existing doc if it does
        } else {
          applyHoldUpdates(tx, docRef, {
            tables,
            holds: nextHolds,
            deletedLabels: expiredLabels,
            extraSet: {
              prices: existing.prices ?? prices ?? DEFAULT_PRICES,
              guests: existing.guests ?? [],
            },
          })
        }

        // there is no conflict if the holds are able to be updated
        return { conflict: false, expiresAt }
      })

      // failure status if there is a conflict
      if (result.conflict) {
        return res.status(409).json({ error: 'Tables no longer available', takenLabels: result.takenLabels })
      }
      // success status if there is not (frontend uses expiresAt to drive the live countdown timer)
      return res.status(200).json({ ok: true, expiresAt: result.expiresAt })
    }

    // releases a "" hold back to null & deletes the key from 'holds' if the caller owns it
    if (action === 'release') {
      if (!holdToken) return res.status(400).json({ error: 'Missing holdToken' })
      await adminDb.runTransaction(async (tx) => {

        // quits if there are no reservations
        const snap = await tx.get(docRef)
        if (!snap.exists) return

        // gets and normalizes the current date's reservation
        const existing = snap.data()
        const { tables, holds, expiredLabels } = normalizeTablesAndHolds(existing, tablesList, nowMs)
        const deletedLabels = [...expiredLabels]

        // loops over the labels that were held and resets their data
        for (const label of labelsList) {
          if (holds[label]?.token === holdToken) {
            tables[label] = null
            delete holds[label]
            deletedLabels.push(label)
          }
        }

        // applies the updates
        applyHoldUpdates(tx, docRef, { tables, holds, deletedLabels })
      })

      // success
      return res.status(200).json({ ok: true })
    }

    // after ?paid=true, confirm only if the hold is still active & owned by the caller
    if (action === 'confirm') {

      // gets their email address
      const email = guest?.contactInfo?.email?.trim().toLowerCase()
      if (!email) return res.status(400).json({ error: 'Missing guest email' })
      const result = await adminDb.runTransaction(async (tx) => {

        // gets the updated fb document data
        const snap = await tx.get(docRef)
        const existing = snap.exists ? snap.data() : {}
        const { tables, holds, expiredLabels } = normalizeTablesAndHolds(existing, tablesList, nowMs)

        // filters out the held labels that have expired
        const expiredRequested = labelsList.filter((label) => expiredLabels.includes(label))
        // filters out the held labels that have been taken by others
        const takenLabels = labelsList.filter((label) => {
          const val = tables[label]
          const confirmedByOther = typeof val === 'string' && val.trim().length > 0 && val.trim().toLowerCase() !== email
          const hold = holds[label]
          const missingOrForeignHold = !hold || (holdToken && hold.token !== holdToken)
          return confirmedByOther || missingOrForeignHold
        })

        // if there are expired or taken tables from the holds
        if (takenLabels.length > 0 || expiredRequested.length > 0) {
          // update the db to reflect the updates
          if (expiredLabels.length > 0) {
            applyHoldUpdates(tx, docRef, { tables, holds, deletedLabels: expiredLabels })
          }
          // return a conflict, as they can no longer book these tables
          return {
            conflict: true,
            expired: expiredRequested.length > 0,
            takenLabels: [...new Set([...takenLabels, ...expiredRequested])],
          }
        }

        // otherwise, store the next holds
        const nextHolds = { ...holds }
        // removes the labels that need to be deleted from the db
        const deletedLabels = [...expiredLabels]
        for (const label of labelsList) {
          tables[label] = email
          delete nextHolds[label]
          deletedLabels.push(label)
        }

        // formats the guest's info
        const confirmedGuest = {
          ...guest,
          contactInfo: { ...guest.contactInfo, email },
        }

        // updates the hold with this new info
        applyHoldUpdates(tx, docRef, {
          tables,
          holds: nextHolds,
          deletedLabels,
          extraSet: {
            prices: existing.prices ?? prices ?? DEFAULT_PRICES,
            guests: [...(existing.guests ?? []), confirmedGuest],
          },
        })

        // no conflicts, as they were saved as a guest
        return { conflict: false }
      })

      // if there was a conflict, display it
      if (result.conflict) {
        return res.status(409).json({
          error: result.expired
            ? 'Reservation hold expired before checkout completed'
            : 'Tables were claimed by another guest during checkout',
          expired: result.expired,
          takenLabels: result.takenLabels,
        })
      }

      // success
      return res.status(200).json({ ok: true })
    }

    // unknown error
    return res.status(400).json({ error: 'Unknown action' })

  // caught error
  } catch (err) {
    console.error('Reservation API error:', err)
    return res.status(500).json({ error: 'Reservation transaction failed' })
  }
}