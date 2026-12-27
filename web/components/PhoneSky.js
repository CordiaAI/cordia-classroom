// The page's own background, drawn again (the three fixed layers styles/tokens.css puts behind every page), for a phone
// surface that must hide the page under it without relying on a blur: the fade under the top bar and the menu.
export default function PhoneSky() {
  return <span className="phone-sky" aria-hidden="true"><i /></span>;
}
