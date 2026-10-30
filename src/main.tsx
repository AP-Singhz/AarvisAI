// Phones get their own app (src/phone) and desktops keep the command center. They share nothing at runtime,
// so a problem in one (such as the desktop's sleep mode) can never block the other.
const params = new URLSearchParams(window.location.search)
const forced = params.get('ui')
const isPhoneDevice = /iPhone|iPod|Android.+Mobile|Mobile.+Android/i.test(navigator.userAgent)
const usePhone = forced === 'phone' || (forced !== 'desktop' && isPhoneDevice)

// Separate loader functions keep the minifier from merging both imports into one call, which made
// Vite attach the desktop stylesheet to the phone app and leave the phone unstyled.
const loaders = {
  phone: () => import('./phone/main'),
  desktop: () => import('./desktop'),
}
void loaders[usePhone ? 'phone' : 'desktop']()
