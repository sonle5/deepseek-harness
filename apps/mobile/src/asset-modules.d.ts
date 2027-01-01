/** The archive is an Expo asset, not a TypeScript module; `require` returns its module reference. */
declare module '*.tar.gz' {
  const asset: number | { readonly uri: string }
  export default asset
}
