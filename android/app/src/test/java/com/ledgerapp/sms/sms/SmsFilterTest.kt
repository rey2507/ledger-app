package com.ledgerapp.sms.sms

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * On-device gate tests. These run with plain JUnit; no Android device is needed.
 * The messages are synthetic.
 */
class SmsFilterTest {

    @Test
    fun acceptsAnHdfcCredit() {
        assertTrue(
            SmsFilter.isCandidate(
                "AD-HDFCBK",
                "Rs.2,500.00 credited to A/c XX1234 on 04-12-26 from RAVI KUMAR. UTR 123456789012.",
            ),
        )
    }

    @Test
    fun acceptsADebitWithHindiWords() {
        assertTrue(
            SmsFilter.isCandidate(
                "VM-SBINB",
                "Rs.1,200.00 आपके खाता XX4567 में जमा किया गया है। 04-12-26",
            ),
        )
    }

    @Test
    fun rejectsAnOtpEvenWithAnAmount() {
        assertFalse(
            SmsFilter.isCandidate(
                "AD-HDFCBK",
                "OTP 998877 for a transaction of Rs 500.00. Do not share.",
            ),
        )
    }

    @Test
    fun rejectsAPersonalNumber() {
        assertFalse(
            SmsFilter.isCandidate(
                "9876543210",
                "Rs 500.00 sent. See you tomorrow.",
            ),
        )
    }

    @Test
    fun rejectsAPromotionWithoutADirection() {
        assertFalse(
            SmsFilter.isCandidate(
                "AD-HDFCBK",
                "Pre-approved loan of Rs 5,00,000. Apply now.",
            ),
        )
    }

    @Test
    fun rejectsABalanceAlert() {
        assertFalse(
            SmsFilter.isCandidate(
                "AD-PNBSMS",
                "Your A/c XX1111 balance is Rs 12,345.00 as on 04-12-26.",
            ),
        )
    }

    @Test
    fun multipartTextStillLooksLikeATransaction() {
        assertTrue(
            SmsFilter.hasTransactionShape(
                "Rs 2,500.00 credited to A/c XX1234 on 04-12-26 from RAVI KUMAR",
            ),
        )
    }
}
