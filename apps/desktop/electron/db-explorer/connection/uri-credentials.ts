import { DBConnectionError } from '@ownshell/core';
import { CommaAndColonSeparatedRecord, ConnectionString } from 'mongodb-connection-string-url';

/** Connection string options that carry a secret (the driver's own redaction list). */
const SECRET_OPTIONS = ['proxyPassword', 'tlsCertificateKeyFilePassword'];
const SECRET_MECHANISM_PROPERTIES = ['AWS_SESSION_TOKEN'];

export interface SplitUri {
  uri: string;
  username: string | null;
  password: string | null;
  /** Secret-bearing options removed from `uri`; OwnShell cannot store them encrypted. */
  secretOptions: string[];
}

const decode = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/** Parses with the driver's own parser, so multi-host and mongodb+srv strings split exactly like the driver reads them. */
function parseMongoUri(uri: string): ConnectionString | null {
  try {
    return new ConnectionString(uri);
  } catch {
    return null;
  }
}

/** Removes every spelling of a case-insensitive key; returns whether one was there. */
function deleteAll(map: { has(name: string): boolean; delete(name: string): unknown }, name: string): boolean {
  let found = false;
  // delete() removes one spelling (the first that matches), so repeat for `proxyPassword` + `PROXYPASSWORD`.
  while (map.has(name)) {
    map.delete(name);
    found = true;
  }
  return found;
}

/**
 * Splits `user:password@` and secret-bearing options off a connection URI so no secret reaches
 * storage in plain text. A mongodb:// or mongodb+srv:// string must parse with the driver's
 * parser, otherwise this throws (the driver could not use it either). Other `scheme://` strings
 * (the form keeps them for PostgreSQL, MySQL, Redis; nothing connects with them) get a plain
 * split: credentials end at the last `@` before the first `/` or `?`. Anything else throws.
 */
export function splitUriCredentials(uri: string): SplitUri {
  const parsed = parseMongoUri(uri);
  if (parsed) {
    const username = decode(parsed.username) || null;
    const password = decode(parsed.password) || null;
    parsed.username = '';
    parsed.password = '';
    const secretOptions: string[] = [];
    for (const option of SECRET_OPTIONS) {
      if (deleteAll(parsed.searchParams, option)) secretOptions.push(option);
    }
    const mechanisms = [...parsed.searchParams]
      .filter(([key]) => key.toLowerCase() === 'authmechanismproperties')
      .map(([, value]) => new CommaAndColonSeparatedRecord(value));
    for (const property of SECRET_MECHANISM_PROPERTIES) {
      if (mechanisms.map((properties) => deleteAll(properties, property)).includes(true)) {
        secretOptions.push(`authMechanismProperties.${property}`);
      }
    }
    if (secretOptions.some((option) => option.startsWith('authMechanismProperties.'))) {
      deleteAll(parsed.searchParams, 'authMechanismProperties');
      for (const properties of mechanisms) {
        if (properties.size) parsed.searchParams.append('authMechanismProperties', properties.toString());
      }
    }
    // Unchanged strings stay byte-identical (toString re-encodes some option values).
    const changed = username || password || secretOptions.length;
    return { uri: changed ? parsed.toString() : uri, username, password, secretOptions };
  }

  const match = /^([a-z][a-z0-9+.-]*:\/\/)([^/?]*)([\s\S]*)$/i.exec(uri);
  if (!match || /^mongodb(\+srv)?:/i.test(uri)) {
    throw new MongoUriOptionError('The connection string is not valid.', 'db.connectionUriInvalid');
  }
  const at = match[2].lastIndexOf('@');
  if (at < 0) return { uri, username: null, password: null, secretOptions: [] };

  const [, scheme, authority, rest] = match;
  const userinfo = authority.slice(0, at);
  const colon = userinfo.indexOf(':');
  return {
    uri: `${scheme}${authority.slice(at + 1)}${rest}`,
    username: decode(colon < 0 ? userinfo : userinfo.slice(0, colon)) || null,
    password: colon < 0 ? null : decode(userinfo.slice(colon + 1)) || null,
    secretOptions: [],
  };
}

/**
 * Puts stored credentials back into a connection URI that has none (multi-host and
 * mongodb+srv included). Credentials already in the URI win.
 */
export function applyUriCredentials(uri: string, username?: string | null, password?: string | null): string {
  if (!username && !password) return uri;
  const parsed = parseMongoUri(uri);
  if (!parsed) return uri;
  // Percent-encode ourselves: the URL setters leave `%` as is, the driver decodes it.
  if (username && !parsed.username) parsed.username = encodeURIComponent(username);
  if (password && !parsed.password) parsed.password = encodeURIComponent(password);
  return parsed.toString();
}

export class MongoUriOptionError extends DBConnectionError {
  constructor(
    message: string,
    readonly i18nKey = 'db.mongoUriSecretOptions',
    code?: string
  ) {
    super(message, code);
  }
}

// Probes pin each seed with directConnection=true. Check the original option first.
export function assertMongoDirectConnection(uri: ConnectionString): void {
  let seen = false;
  for (const [key, value] of uri.searchParams) {
    if (key.toLowerCase() !== 'directconnection') continue;
    if (seen || (value !== 'true' && value !== 'false')) {
      const code = 'MONGO_DIRECT_CONNECTION_INVALID';
      throw new MongoUriOptionError('Use directConnection once with either true or false.', `db.connectionErrors.${code}`, code);
    }
    seen = true;
  }
}

/** A stored connection URI must not carry secrets that OwnShell cannot encrypt. */
export function assertNoSecretUriOptions(split: SplitUri): void {
  if (split.secretOptions.length) {
    throw new MongoUriOptionError(
      `The connection string option ${split.secretOptions.join(', ')} holds a secret and cannot be saved. Remove it from the connection string.`
    );
  }
}

/**
 * The connection string as the renderer may see it: no user info, no secret option. A string
 * that cannot be split is hidden (null), since it could hold a password in an unknown place.
 */
export function connectionUriForRenderer(uri: string | null | undefined): string | null {
  if (!uri) return null;
  try {
    return splitUriCredentials(uri).uri;
  } catch {
    return null;
  }
}
