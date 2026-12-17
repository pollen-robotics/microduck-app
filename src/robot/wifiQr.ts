/**
 * Wi-Fi QR codes, as routers and phones print them. Imports nothing, so the
 * test can compile it on its own (`tests/wifi-qr.test.mjs`).
 */

/** A network from a Wi-Fi QR code: the `WIFI:T:WPA;S:name;P:password;;`
 *  a router's sticker or a phone's "Share" screen shows. */
export type WifiQr = { ssid: string; password: string; security: string; hidden: boolean };

/** The network in a Wi-Fi QR code's text, or `null` for anything else. Fields
 *  in any order; `\\`, `\;`, `\,`, `\:` and `\"` are escapes. */
export function wifiQrOf(text: string): WifiQr | null {
  const body = text.trim();
  if (!/^WIFI:/i.test(body)) return null;
  const fields: Record<string, string> = {};
  let key = '';
  let value = '';
  let inValue = false;
  for (let i = 5; i < body.length; i++) {
    const c = body[i];
    if (c === '\\' && i + 1 < body.length) {
      if (inValue) value += body[++i];
      else key += body[++i];
    } else if (!inValue && c === ':') inValue = true;
    else if (c === ';') {
      if (key) fields[key.toUpperCase()] = value;
      key = '';
      value = '';
      inValue = false;
    } else if (inValue) value += c;
    else key += c;
  }
  if (key) fields[key.toUpperCase()] = value;
  const ssid = fields.S;
  if (!ssid) return null;
  return {
    ssid,
    password: fields.P ?? '',
    security: (fields.T ?? (fields.P ? 'WPA' : 'nopass')).toUpperCase(),
    hidden: /^true$/i.test(fields.H ?? ''),
  };
}
