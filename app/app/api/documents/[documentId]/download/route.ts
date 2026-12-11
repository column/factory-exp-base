import { eq } from 'drizzle-orm';
import { type NextRequest } from 'next/server';

import { getDb } from '@/lib/db';
import logger from '@/lib/logger';
import { resourceProxyHeaders, resourceProxyUrl } from '@/lib/resource-proxy';
import { documents } from '@/lib/schema';

// Streams a document's underlying S3 object to the browser as an attachment.
// The metadata (which bucket/key) comes from the API DB `documents` row; the
// bytes are fetched through internalappsproxy's S3 resource proxy, which signs
// the request (SigV4) and enforces the app's S3 access. No AWS SDK is used.
//
// `next build` imports route modules to register them, so force-dynamic keeps
// Next from trying to evaluate this at build time when env/DB are unset.
export const dynamic = 'force-dynamic';

// Parses `s3://<bucket>/<key>` (scheme case-insensitive, as stored in
// `file_path`) into its bucket and key. Returns null for anything else.
function parseS3Path(filePath: string): { bucket: string; key: string } | null {
  const match = /^s3:\/\/([^/]+)\/(.+)$/i.exec(filePath);
  if (!match) {
    return null;
  }
  return { bucket: match[1], key: match[2] };
}

// Builds the `/resources/s3/<bucket>/<key>` proxy path with each segment
// percent-encoded. Document keys embed the original uploaded filename, which
// can contain spaces, `#`, `?`, and other reserved characters; without
// encoding a `#` would be read as a URL fragment (and never reach the proxy)
// and a `?` as a query string (which the S3 proxy rejects). `/` separators are
// preserved by encoding per segment.
function s3ProxyPath(bucket: string, key: string): string {
  const encodedKey = key.split('/').map(encodeURIComponent).join('/');
  return `/resources/s3/${encodeURIComponent(bucket)}/${encodedKey}`;
}

function downloadFilename(key: string): string {
  const segments = key.split('/');
  return segments[segments.length - 1] || 'download';
}

// Builds a Content-Disposition value that survives arbitrary filenames. The
// quoted `filename` is a sanitized ASCII fallback (control/non-ASCII chars and
// `"`/`\` replaced) for older clients; `filename*` carries the exact name
// RFC 5987-encoded. encodeURIComponent leaves a few non-attr-char bytes raw,
// so `'`, `(`, `)`, and `*` are escaped explicitly.
function attachmentDisposition(filename: string): string {
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase(),
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ documentId: string }> },
) {
  const { documentId } = await params;
  const platformId = request.nextUrl.searchParams.get('platform_id');

  const [doc] = await getDb()
    .select({
      platformId: documents.platformId,
      filePath: documents.filePath,
    })
    .from(documents)
    .where(eq(documents.documentId, documentId))
    .limit(1);

  if (!doc) {
    return new Response('document not found', { status: 404 });
  }
  // Optional scoping: when the caller passes platform_id, only serve a row
  // owned by that platform. Treated as not-found so the route never reveals
  // whether a document exists under a different platform.
  if (platformId && doc.platformId !== platformId) {
    return new Response('document not found', { status: 404 });
  }

  const parsed = parseS3Path(doc.filePath);
  if (!parsed) {
    logger.error(
      { document_id: documentId, file_path: doc.filePath },
      'document file_path is not an s3:// URL',
    );
    return new Response('document has an unsupported file_path', { status: 502 });
  }

  const proxyPath = s3ProxyPath(parsed.bucket, parsed.key);
  let upstream: Response;
  try {
    upstream = await fetch(resourceProxyUrl(proxyPath), {
      headers: resourceProxyHeaders(),
      cache: 'no-store',
    });
  } catch (err) {
    logger.error(
      { err, document_id: documentId, bucket: parsed.bucket },
      'failed to reach internalappsproxy for S3 download',
    );
    return new Response(
      'could not reach the S3 resource proxy — check INTERNALAPPSPROXY_URL and that the app has S3 read access',
      { status: 502 },
    );
  }

  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text().catch(() => '');
    logger.error(
      {
        document_id: documentId,
        bucket: parsed.bucket,
        status: upstream.status,
        body: detail.slice(0, 500),
      },
      'S3 resource proxy returned an error',
    );
    // 403 almost always means the app lacks an S3 grant on the bucket/prefix;
    // surface it as-is so the setup gap is obvious. Everything else is a
    // gateway failure from the app's perspective.
    const status = upstream.status === 403 ? 403 : 502;
    return new Response(
      'S3 download failed — confirm the app has S3 read access to this bucket/prefix',
      { status },
    );
  }

  const headers = new Headers();
  headers.set(
    'content-type',
    upstream.headers.get('content-type') ?? 'application/octet-stream',
  );
  headers.set(
    'content-disposition',
    attachmentDisposition(downloadFilename(parsed.key)),
  );
  const contentLength = upstream.headers.get('content-length');
  if (contentLength) {
    headers.set('content-length', contentLength);
  }

  return new Response(upstream.body, { status: 200, headers });
}
