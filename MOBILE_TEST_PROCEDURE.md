# PokeScan phone test procedure

No physical phone was available in the cloud test environment. Therefore no
mobile camera results are claimed. Follow these steps on your own phone and
record what happens.

Use the Preview URL: https://gradevision-3o7zbz-preview.freebuff.site
Open it in Chrome on Android or Safari on iPhone. Use a secure HTTPS link.

## 0. Record the setup

Write down: phone model, operating system version, browser and version,
lighting (daylight, room lamp, dim room), and whether the card is bare, in a
sleeve or in a toploader.

## 1. Camera permission and rear camera

1. Open the Preview URL.
2. If the browser asks for camera permission, allow it.
3. If permission was denied before, allow Camera in the site settings, reload
   the page, then tap **Start camera**.
4. Check that the preview shows the **rear** camera, not your face.
5. Turn on **Diagnostics**. Check `Facing mode` says `environment` and
   `Video` shows a resolution.
6. Deny permission once and reload. Check that a clear message appears and the
   **Upload photo** button still works.

## 2. Continuous scanning

1. Point the rear camera at one card. Fill most of the preview with the card.
2. Hold still. Check that the status says detecting, then identifying, then
   **Identified** (or **Uncertain**).
3. Write down the time from showing the card until the card appears in the
   added list. Use a stopwatch or the Diagnostics `Last scan` value.
4. Keep the same card in view for 5 seconds. Check that it is **not added
   again**. The status should say the card is still in view.
5. Remove the card from view. Wait 1 second, then show the **same** card again.
   It is blocked for about 4 seconds after it leaves. Wait 5 seconds and show
   it again. Check that the second copy is added.
6. Remove the card, then show a **different** card. Check that the camera does
   not restart and the new card is added.
7. Check the green dot says **Camera live · scanning continuously** and that
   the preview stays smooth during OCR.

## 3. Focus and lighting recovery

1. Cover the lens for 1 second, then uncover it. Check that the preview
   recovers and scanning continues.
2. Move from a bright lamp to shade. Check that exposure recovers and a card
   is accepted within a few seconds.
3. Shake the phone while a card is shown. Check that blurry frames show
   **Hold steady — trying another camera frame** and no wrong card is added
   from the blur.
4. Move close to a glare spot on a holo card. Check that the scan either waits
   or sends the card to **Needs review**.

## 4. Confidence levels

1. Show a clear card with a readable number. It should add as **Identified**
   (verified).
2. Show a clear card where the tiny number is hard to read. It should add with
   the amber **Uncertain · check the collector number** marker. It must not
   look verified.
3. Show a card at an angle or in poor light until the text is unreadable. It
   should go to **Needs review**, not the added list.
4. Tap the **Review** count card. Check that the page scrolls to Needs review.
5. In Needs review, tap **Confirm** on a candidate. Check that the card moves
   to the added list. Add two review cards and check **Delete**, **Clear All**
   and **Undo**.

## 5. Twenty-card run and performance

1. Start a new session with **Clear session**.
2. Scan 20 different physical cards, one after another. Remove each card and
   show the next after it is added.
3. Record for each card: name shown, verified or uncertain, number shown,
   time to add, and whether the interface stayed responsive.
4. Note any wrong card, missed card, wrong collector number, frozen preview,
   camera restart, or duplicate that was blocked incorrectly.
5. Check phone memory or battery use if your phone shows it. Check that the
   phone is not unusually hot after 20 cards.

## 6. Mobile layout

Check in portrait and landscape:

1. The camera preview is tall enough to frame one card.
2. Card name, set, number and price are readable without zoom.
3. Buttons are easy to press with a thumb (about 44 px high).
4. The status badge is readable over the preview and shows a spinner while
   identifying.
5. Needs review and the added list can be reached without the page jumping
   while OCR runs.

## 7. Cleanup and background behaviour

1. Press the phone Home button while scanning, wait 5 seconds, then return.
   Check that the camera resumes or shows a clear message with **Start
   camera**.
2. Use the in-app menu to leave the scanner for History. Check that the phone
   camera indicator turns off.
3. Return to Scanner. Check that the camera starts once and scanning works.
4. Reload the page during a session. Check that the saved session comes back.

## 8. Report back

Report only what you saw. Separate physical phone results from desktop
results. Do not report composite or desktop results as phone results.

## 9. iPhone OCR diagnostics retest (Phase 5)

1. Open the Preview on the iPhone and allow the camera.
2. Open **Diagnostics**. Wait for **OCR worker status** to settle.
   - Expected on a phone: Device profile "Phone / low memory · mobile model
     profile", runtime "Web Worker · wasm · phone profile · model tiny".
   - Record the exact **Model loading**, **Recovery attempts**, **Memory failure
     detected**, **OCR error**, **Number OCR reads** and **Last scan duration**
     rows.
3. Scan one clear physical card. Record: name, set, number, verified or
   Uncertain, and scan duration.
4. If status says "Failed — free OCR fallback active": scan three more cards.
   Check that the card is never marked verified without a matching collector
   number, and that Needs Review works. Tap **Retry OCR engine** once. Record
   whether it returns to Ready or fails again.
5. Scan 20 cards in one session. Note wrong names, wrong numbers, cards sent
   to Needs Review, scan durations, phone heat, and whether the preview stays
   smooth.
6. Report the Diagnostics error text exactly as shown.
