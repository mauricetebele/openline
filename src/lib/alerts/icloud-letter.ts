/**
 * The iCloud-lock letter sent to a buyer when a returned device is still linked
 * to an Apple ID. Shared by the Alerts UI and the Maximus auto-send on a
 * RETURN_ICLOUD_ON alert. Pure text — safe on client and server.
 */
export function generateICloudLetter(firstName: string, productTitle: string): string {
  return `Dear ${firstName || 'Customer'},

Thank you for initiating your return request for ${productTitle || 'your item'}.

Our system has detected that the device associated with your order is still linked to an Apple ID (iCloud lock enabled).

For security and privacy reasons, we are unable to process a refund for any device that remains Apple ID locked.

To avoid delay in the processing of your return, please read the following:

Before returning your device, please ensure that "Find My iPhone" is turned off and the Apple ID is removed.

How to remove your Apple ID:

Option 1: Directly from the device
• Go to Settings
• Tap your name at the top
• Scroll down and tap Sign Out
• Enter your Apple ID password to confirm
• Then go to Settings > General > Transfer or Reset iPhone > Erase All Content and Settings

Option 2: From another iPhone or iPad
• Open Settings
• Tap your name
• Select the device from your list
• Tap Remove from Account

Option 3: From a computer (iCloud)
• Go to www.icloud.com
• Sign in with your Apple ID
• Click Find iPhone
• Select All Devices at the top
• Choose the device
• Click Remove from Account

If you have already shipped the device, you can still remove the Apple ID remotely using the iCloud steps above. This will allow us to proceed with your return once received.

If the device is returned while still Apple ID locked, we will be unable to complete a refund until the lock is removed.

If you need assistance, please reply to this message and our team will be happy to help.

Thank you for your cooperation.
Prime Mobility Returns`
}

/** Subject line for the auto-sent iCloud letter. */
export function icloudLetterSubject(orderId: string): string {
  return `Urgent! Regarding Your Amazon Return for Order # ${orderId}`
}
