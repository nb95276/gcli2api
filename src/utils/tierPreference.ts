import { UserTierId } from '../gemini/codeAssistTypes.js';

export function normalizeTierId(
  value?: string | null,
): UserTierId | undefined {
  if (!value) {
    return undefined;
  }
  const normalized = value.toLowerCase();
  return (Object.values(UserTierId) as string[]).find(
    (tier) => tier === normalized,
  ) as UserTierId | undefined;
}
