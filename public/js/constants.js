/**
 * Client-side constants that mirror server limits.
 *
 * These exist to phrase a hint before an upload rather than to enforce anything — the
 * server checks the real limits and is the only thing that can refuse a file.
 */

export const MAX_UPLOAD_MB = 10;
export const MAX_ATTACHMENT_MB = 5;
export const MAX_ATTACHMENTS = 3;

export const MAX_UPLOAD_HINT =
  `Excel (.xlsx) or CSV, up to ${MAX_UPLOAD_MB} MB. The first worksheet is read.`;

export const ATTACHMENT_HINT =
  `Up to ${MAX_ATTACHMENTS} files, ${MAX_ATTACHMENT_MB} MB each.`;
