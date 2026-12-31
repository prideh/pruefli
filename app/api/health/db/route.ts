import { NextResponse } from 'next/server';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

const DB_HEALTH_TIMEOUT_MS = 5_000;

const NO_STORE_HEADERS = {
  'Cache-Control': 'no-store',
} as const;

/**
 * Bewusst oeffentlicher Datenbank-Health-Endpoint (keine Mandantendaten).
 * Fuehrt eine echte SELECT-1-Abfrage ueber den bestehenden Prisma-Client aus,
 * um tote DB-Verbindungen oder falsche Hosts zuverlaessig zu erkennen.
 */
export async function GET() {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  try {
    const queryPromise = Promise.resolve(db.$queryRaw`SELECT 1`);
    // Verhindert UnhandledPromiseRejection, falls die DB erst nach dem Timeout fehlschlaegt
    queryPromise.catch(() => {});

    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(new Error('DB_HEALTH_TIMEOUT'));
      }, DB_HEALTH_TIMEOUT_MS);
    });

    await Promise.race([queryPromise, timeoutPromise]);

    return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503, headers: NO_STORE_HEADERS });
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}
