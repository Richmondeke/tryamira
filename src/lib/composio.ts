/** Runs a Composio tool as one user. Server-only: do not re-export from a 'use server' file. */
export async function runComposioAs(entityId: string, actionSlug: string, args: any = {}) {
  const apiKey = process.env.COMPOSIO_API_KEY;
  if (!apiKey || apiKey === 'undefined' || apiKey === 'null' || apiKey.trim() === '') {
    return { success: false, error: 'COMPOSIO_API_KEY is not configured.' };
  }
  try {
    const { Composio } = await import('@composio/core');
    const composio = new Composio({
      apiKey,
      toolkitVersions: { gmail: '20260721_00', googlecalendar: '20260721_00' }
    });
    const res = await composio.tools.execute(actionSlug as any, { userId: entityId, arguments: args });
    if (res && res.successful) return { success: true, data: res.data, logId: res.logId };
    return { success: false, error: res?.error || 'Composio execution returned unsuccessful' };
  } catch (err: any) {
    console.error('Error executing Composio action via SDK:', err);
    return { success: false, error: err.message || 'Failed to execute Composio action' };
  }
}

/** The account used for Amira's own outgoing mail. */
export const ownerEntityId = () => process.env.AMIRA_OWNER_ENTITY_ID || '79ce9d25-e98c-4a87-8119-6941ebb39daa';
