// SVAR locale packages ship no type declarations.
declare module '@svar-ui/filemanager-locales' {
  type FileManagerWords = { filemanager: Record<string, string> }
  export const en: FileManagerWords
  export const cn: FileManagerWords
}

declare module '@svar-ui/core-locales' {
  type CoreWords = Record<string, unknown>
  export const en: CoreWords
  export const cn: CoreWords
}
