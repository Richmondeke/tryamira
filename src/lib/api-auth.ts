import { NextRequest } from 'next/server';
import { secretMatches } from './guard';

/**
 * Checks the Bearer token on /api/v1. These routes use Amira's own Vapi account,
 * so only the server's secret is accepted. Per-workspace keys do not exist yet:
 * when they do, look them up here and limit each one to its own workspace.
 */
export function validateApiToken(req: NextRequest): { valid: boolean; key?: string; error?: string } {
  const header = req.headers.get('authorization');
  if (!header?.startsWith('Bearer ')) {
    return { valid: false, error: 'Unauthorized. Missing or malformed "Authorization: Bearer <API_KEY>" header.' };
  }
  const token = header.slice(7).trim();
  if (secretMatches(token, process.env.AMIRA_API_SECRET_KEY)) return { valid: true, key: token };
  return { valid: false, error: 'Unauthorized. Invalid API key.' };
}
