import { createHash } from 'node:crypto';
import { documentMetadataSchema } from '@virallens/shared/api';
import { PDFDocument } from 'pdf-lib';
import { ApiError } from '../http-errors.ts';

const formats = { pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', markdown: 'text/markdown' } as const;

export async function validateUpload(file: { originalname: string; buffer: Buffer }, body: Record<string, unknown>, maxPages: number)
{
  const originalFilename = file.originalname.split(/[/\\]/).at(-1)?.trim().normalize('NFC') ?? '';

  const extension = originalFilename.split('.').at(-1)?.toLowerCase();

  if (!originalFilename || originalFilename.length > 255 || /[\p{Cc}]/u.test(originalFilename))
  {
    throw new ApiError(400, 'INVALID_REQUEST', 'Use a filename of 255 characters or fewer.');
  }

  if (!extension || !originalFilename.includes('.') || !Object.hasOwn(formats, extension))
  {
    throw new ApiError(415, 'UNSUPPORTED_MEDIA', 'Choose a PDF, TXT, or Markdown file.');
  }

  const mimeType = formats[extension as keyof typeof formats];

  const isPdf = file.buffer.subarray(0, 5).toString('ascii') === '%PDF-';

  if ((mimeType === 'application/pdf') !== isPdf)
  {
    throw new ApiError(415, 'UNSUPPORTED_MEDIA', 'The file content does not match its extension.');
  }

  let pageCount: number | undefined;

  if (isPdf)
  {
    try
    {
      const pdf = await PDFDocument.load(file.buffer, { ignoreEncryption: false, throwOnInvalidObject: true });

      pageCount = pdf.getPageCount();

      if (!pageCount) throw new Error('Empty PDF');
    }
    catch
    {
      throw new ApiError(422, 'INVALID_DOCUMENT', 'The PDF is damaged, empty, or password protected.');
    }

    if (pageCount > maxPages) throw new ApiError(413, 'UPLOAD_TOO_LARGE', `PDFs may contain up to ${maxPages} pages.`);
  }
  else
  {
    try
    {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(file.buffer);

      if (!text.trim() || /[\u0000-\u0008\u000B\u000E-\u001F\u007F]/u.test(text)) throw new Error('Invalid text');
    }
    catch
    {
      throw new ApiError(422, 'INVALID_DOCUMENT', 'Text documents must contain readable UTF-8 text.');
    }
  }

  let tags: unknown = body.tags;

  if (typeof tags === 'string')
  {
    try
    {
      tags = JSON.parse(tags);
    }
    catch
    {
      throw new ApiError(400, 'INVALID_REQUEST', 'Tags must be a JSON array.');
    }
  }

  const metadata = documentMetadataSchema.safeParse({ ...body, tags });

  if (!metadata.success) throw new ApiError(400, 'INVALID_REQUEST', 'Check the document name, description, and tags.');

  const name = metadata.data.name ?? Array.from(originalFilename).slice(0, 120).join('');

  const sha256 = createHash('sha256').update(file.buffer).digest('hex');

  const fingerprint = createHash('sha256').update(JSON.stringify({
    name, originalFilename, sha256, tags: metadata.data.tags, description: metadata.data.description,
  })).digest('hex');

  return { originalFilename, mimeType, extension, pageCount, ...metadata.data, name, sha256, fingerprint, bytes: file.buffer };
}

export type ValidatedUpload = Awaited<ReturnType<typeof validateUpload>>;
