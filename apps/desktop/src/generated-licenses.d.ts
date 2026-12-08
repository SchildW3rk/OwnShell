declare module '*/generated/licenses.json' {
  interface LicenseEntry {
    name: string;
    version: string;
    license: string;
    url: string;
  }

  const metadata: { application: LicenseEntry; libraries: LicenseEntry[] };
  export default metadata;
}
