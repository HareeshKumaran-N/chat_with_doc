import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectVersionsCommand, PutObjectCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3';

type StoredOriginal = { objectKey: string; sha256?: string; byteSize: number; objectVersionId?: string };

function missing(error: unknown) {
  return error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404;
}

export function createOriginalStorage(config: { B2_ENDPOINT: string; B2_REGION: string; B2_BUCKET: string; B2_KEY_ID: string; B2_APPLICATION_KEY: string }) {
  const endpoint = URL.parse(config.B2_ENDPOINT.includes('://') ? config.B2_ENDPOINT : `https://${config.B2_ENDPOINT}`);

  if (!endpoint || endpoint.origin !== `https://s3.${config.B2_REGION}.backblazeb2.com` || endpoint.username || endpoint.password) {
    throw new Error('B2_ENDPOINT and B2_REGION must name the same Backblaze S3 endpoint.');
  }

  const client = new S3Client({
    endpoint: endpoint.origin,
    region: config.B2_REGION,
    credentials: { accessKeyId: config.B2_KEY_ID, secretAccessKey: config.B2_APPLICATION_KEY },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    maxAttempts: 1,
  });

  const Bucket = config.B2_BUCKET;

  const deadline = () => ({ abortSignal: AbortSignal.timeout(25_000) });

  return {
    async head(original: StoredOriginal) {
      try {
        const result = await client.send(new HeadObjectCommand({ Bucket, Key: original.objectKey }), deadline());

        if (!result.VersionId || result.Metadata?.sha256 !== original.sha256 || result.ContentLength !== original.byteSize) {
          throw new Error('Storage identity could not be confirmed.');
        }

        return result.VersionId;
      } catch (error) {
        if (missing(error)) return null;

        throw error;
      }
    },
    async put(original: StoredOriginal, bytes: Buffer, contentType: string) {
      const result = await client.send(new PutObjectCommand({
        Bucket, Key: original.objectKey, Body: bytes, ContentType: contentType,
        Metadata: { sha256: original.sha256 ?? '' }, CacheControl: 'no-store',
      }), deadline());

      if (!result.VersionId) throw new Error('Storage did not confirm an object version.');

      return result.VersionId;
    },
    async read(original: StoredOriginal, keepBytes: boolean): Promise<
      { outcome: 'verified'; bytes?: Buffer } | { outcome: 'missing' | 'mismatch' }
    > {
      if (!original.objectVersionId || !original.sha256) return { outcome: 'mismatch' };

      try {
        const result = await client.send(new GetObjectCommand({
          Bucket, Key: original.objectKey, VersionId: original.objectVersionId,
        }), deadline());

        const body = result.Body;

        if (!(body instanceof Readable)) throw new Error('Storage did not return a readable stream.');

        if (result.VersionId !== original.objectVersionId || result.ContentLength !== original.byteSize) {
          body.destroy();

          return { outcome: 'mismatch' };
        }

        const hash = createHash('sha256');

        const chunks: Buffer[] = [];

        let bytes = 0;

        for await (const chunk of body as AsyncIterable<Buffer>) {
          bytes += chunk.byteLength;

          if (bytes > original.byteSize) return { outcome: 'mismatch' };

          hash.update(chunk);

          if (keepBytes) chunks.push(chunk);
        }

        if (bytes !== original.byteSize || hash.digest('hex') !== original.sha256) return { outcome: 'mismatch' };

        return { outcome: 'verified', bytes: keepBytes ? Buffer.concat(chunks, bytes) : undefined };
      } catch (error) {
        if (missing(error)) return { outcome: 'missing' };

        throw error;
      }
    },
    async verify(original: StoredOriginal): Promise<'verified' | 'missing' | 'mismatch'> {
      return (await this.read(original, false)).outcome;
    },
    async removeOriginal(objectKey: string) {
      const list = () => client.send(new ListObjectVersionsCommand({ Bucket, Prefix: objectKey, MaxKeys: 5 }), deadline());

      const found = await list();

      for (const item of [...(found.Versions ?? []), ...(found.DeleteMarkers ?? [])]) {
        if (item.Key !== objectKey || !item.VersionId) continue;

        await client.send(new DeleteObjectCommand({ Bucket, Key: objectKey, VersionId: item.VersionId }), deadline()).catch((error) => {
          if (!missing(error)) throw error;
        });
      }

      const remaining = await list();

      return !remaining.IsTruncated && ![...(remaining.Versions ?? []), ...(remaining.DeleteMarkers ?? [])]
        .some((item) => item.Key === objectKey);
    },
    close() {
      client.destroy();
    },
  };
}

export type OriginalStorage = Pick<ReturnType<typeof createOriginalStorage>, 'head' | 'put' | 'verify'>;
