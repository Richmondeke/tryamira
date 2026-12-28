import crypto from 'crypto';
import { createClient } from '@/utils/supabase/server';

/** The logged-in user, or null. Never trust a user or workspace id sent by the browser. */
export async function currentUser() {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return null;
    let role = 'user';
    try {
      const { data } = await supabase.from('profiles').select('role').eq('id', user.id).maybeSingle();
      role = data?.role || 'user';
    } catch { /* no profile row: treat as a normal user */ }
    return { supabase, user, isAdmin: role === 'admin' };
  } catch {
    return null;
  }
}

/** True when this user owns the Vapi assistant. One Vapi account holds every customer's assistants. */
export async function canUseAssistant(session: NonNullable<Awaited<ReturnType<typeof currentUser>>>, assistantId: string): Promise<boolean> {
  if (session.isAdmin) return true;
  try {
    const { data: profile } = await session.supabase.from('profiles').select('vapi_assistant_id').eq('id', session.user.id).maybeSingle();
    if (profile?.vapi_assistant_id === assistantId) return true;
    const { data: agent } = await session.supabase.from('workspace_agents').select('id').eq('id', assistantId).maybeSingle();
    return agent?.id === assistantId;
  } catch {
    return false;
  }
}

/** Compares secrets in constant time. A missing secret on either side never matches. */
export function secretMatches(given: string | null | undefined, expected: string | null | undefined): boolean {
  if (!given || !expected) return false;
  const h = (s: string) => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(h(given), h(expected));
}
