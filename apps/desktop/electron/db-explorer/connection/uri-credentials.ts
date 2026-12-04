/**
 * Splits `user:password@` off a connection URI so the password never reaches storage in plain
 * text. String based on purpose: `new URL` rejects multi-host URIs (`mongodb://u:p@h1,h2/`).
 * Credentials end at the last `@` before the first `/` or `?`; drivers require those to be
 * percent-encoded inside credentials.
 */
export function splitUriCredentials(uri: string): {
  uri: string;
  username: string | null;
  password: string | null;
} {
  const match = /^([a-z][a-z0-9+.-]*:\/\/)([^/?]*)([\s\S]*)$/i.exec(uri);
  const at = match ? match[2].lastIndexOf('@') : -1;
  if (!match || at < 0) return { uri, username: null, password: null };

  const [, scheme, authority, rest] = match;
  const userinfo = authority.slice(0, at);
  const colon = userinfo.indexOf(':');
  const decode = (value: string) => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  };
  return {
    uri: `${scheme}${authority.slice(at + 1)}${rest}`,
    username: decode(colon < 0 ? userinfo : userinfo.slice(0, colon)) || null,
    password: colon < 0 ? null : decode(userinfo.slice(colon + 1)) || null,
  };
}
