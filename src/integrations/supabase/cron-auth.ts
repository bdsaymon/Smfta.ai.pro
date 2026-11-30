// Cron auth for scheduled-task wake-up pings (own deployment, no hosted gateway).
// The caller sends `Authorization: Bearer <SMFTA_CRON_SECRET>`; the previous
// secret is accepted during rotation via SMFTA_CRON_SECRET_PREVIOUS.
// Set SMFTA_CRON_SECRET in the deployment environment (see .env.example).
// NOTE: no caller in src/ currently uses this helper — it is kept for the
// /api/tasks/run wake-up ping (vercel.json cron) when it is wired up.
export async function authenticateCronRequest(
  request: Request,
): Promise<Response | null> {
  const currentSecret = process.env['SMFTA_CRON_SECRET']
  const previousSecret = process.env['SMFTA_CRON_SECRET_PREVIOUS']

  if (!currentSecret) {
    return new Response('Server configuration error', { status: 500 })
  }

  const match = /^Bearer ([^\s,]+)$/.exec(
    request.headers.get('authorization') ?? '',
  )
  const token = match?.[1]
  if (!token) {
    return new Response('Unauthorized', { status: 401 })
  }

  const { createHash, timingSafeEqual } = await import('node:crypto')
  const digest = (value: string) =>
    createHash('sha256').update(value, 'utf8').digest()
  const providedDigest = digest(token)
  const currentMatches = timingSafeEqual(providedDigest, digest(currentSecret))
  const previousMatches = timingSafeEqual(
    providedDigest,
    digest(previousSecret ?? currentSecret),
  )

  if (!currentMatches && !previousMatches) {
    return new Response('Unauthorized', { status: 401 })
  }

  return null
}
