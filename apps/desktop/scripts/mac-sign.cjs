// electron-builder 26 hands codesign the certificate *name*, which fails for non-ASCII names
// ("René ... : no identity found"). Its custom-sign hook gets opts.identity as the cert hash instead.
const { signAsync } = require('@electron/osx-sign')

module.exports = (opts) => signAsync(opts)
