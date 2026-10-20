// Size limits for file-manager uploads and downloads, shared by client and server.

export const MAX_FILE_TRANSFER_BYTES = 200 * 1024 * 1024

// Multipart framing and the session/path fields ride on top of the file bytes.
export const MAX_UPLOAD_REQUEST_BYTES = MAX_FILE_TRANSFER_BYTES + 1024 * 1024
