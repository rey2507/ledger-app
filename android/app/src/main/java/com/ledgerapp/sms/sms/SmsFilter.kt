package com.ledgerapp.sms.sms

/**
 * The on-device gate.
 *
 * Runs before anything is queued or uploaded. It is intentionally conservative:
 * only bank-style sender ids, only messages with an amount and a credit/debit
 * marker, and never an OTP, password or verification code. A message that fails
 * here is not stored, not uploaded and never seen by the server.
 *
 * The full parse happens on the server, so bank formats can be improved without
 * shipping a new APK. This class only decides "could this be a transaction?".
 */
object SmsFilter {

    private val otp = Regex(
        "(?i)\\b(otp|o\\.?t\\.?p|one[\\s-]?time\\s+(password|code)|verification\\s+code|" +
            "login\\s+code|auth(?:entication)?\\s+code|passcode|do\\s+not\\s+share|never\\s+share)\\b" +
            "|ओटीपी|सत्यापन\\s+कोड|पासवर्ड",
    )

    private val amount = Regex("(?i)(₹|rs\\.?|inr)\\s*[0-9]")

    private val credit = Regex(
        "(?i)\\b(credited|credit|received|receipt|deposited|deposit|refund(ed)?|reversal|reversed|cashback|inward)\\b" +
            "|जमा|क्रेडिट|प्राप्त",
    )

    private val debit = Regex(
        "(?i)\\b(debited|debit|withdrawn|withdrawal|paid|sent|spent|purchase[ds]?|outward|transferred)\\b" +
            "|निकासी|डेबिट|भुगतान|खर्च",
    )

    /** AD-HDFCBK, VM-ICICIB, JW-SBINB-S ... */
    private val operatorSender = Regex("^[A-Z]{2}-[A-Z0-9]{4,10}(-[A-Z])?$")

    /** Some senders arrive without the operator prefix (HDFCBK, ICICIB). */
    private val bareSender = Regex("^[A-Z]{4,10}$")

    fun isOtp(body: String): Boolean = otp.containsMatchIn(body)

    fun hasTransactionShape(body: String): Boolean =
        amount.containsMatchIn(body) && (credit.containsMatchIn(body) || debit.containsMatchIn(body))

    fun isBankSender(sender: String): Boolean {
        val normalised = sender.trim().uppercase()
        return operatorSender.matches(normalised) || bareSender.matches(normalised)
    }

    /**
     * True only when the message is worth uploading. Promotions, OTPs, personal
     * conversations from a 10-digit number and bank alerts without money are all
     * rejected here.
     */
    fun isCandidate(sender: String, body: String): Boolean {
        if (body.isBlank() || body.length > 4000) return false
        if (isOtp(body)) return false
        if (!isBankSender(sender)) return false
        return hasTransactionShape(body)
    }
}
