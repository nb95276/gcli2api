import { setTimeout as delay } from 'node:timers/promises';
import { CodeAssistHttpClient, defaultClientMetadata } from './codeAssistClient.js';
import {
  LoadCodeAssistResponse,
  OnboardUserRequest,
  UserTierId,
} from './codeAssistTypes.js';
import { HttpError } from '../utils/errors.js';
import { logger } from '../logger.js';

export interface ProvisionedProject {
  projectId: string | null;
  userTier: UserTierId;
}

export async function ensureProjectProvisioned(
  client: CodeAssistHttpClient,
  explicitProjectId?: string,
  preferredTier?: UserTierId,
): Promise<ProvisionedProject> {
  const baseMetadata = { ...defaultClientMetadata };
  const loadMetadata = explicitProjectId
    ? { ...baseMetadata, duetProject: explicitProjectId }
    : baseMetadata;

  logger.info(
    { explicitProjectId },
    'Loading Code Assist quota state before onboarding',
  );

  const loadRes = await client.loadCodeAssist({
    cloudaicompanionProject: explicitProjectId,
    metadata: loadMetadata,
  });

  const tierMismatch =
    Boolean(preferredTier) &&
    loadRes.currentTier &&
    loadRes.currentTier.id !== preferredTier;

  if (loadRes.currentTier && !tierMismatch) {
    if (loadRes.cloudaicompanionProject) {
      logger.info(
        {
          projectId: loadRes.cloudaicompanionProject,
          tier: loadRes.currentTier.id,
        },
        'Account already provisioned',
      );
      return {
        projectId: loadRes.cloudaicompanionProject,
        userTier: loadRes.currentTier.id,
      };
    }
    if (explicitProjectId) {
      return {
        projectId: explicitProjectId,
        userTier: loadRes.currentTier.id,
      };
    }
    throw new HttpError(
      'Gemini account requires an explicit Google Cloud project.',
      400,
    );
  }

  if (tierMismatch) {
    logger.info(
      {
        currentTier: loadRes.currentTier?.id,
        preferredTier,
      },
      'Re-onboarding account to honor tier preference',
    );
  }

  const tier = getOnboardTier(loadRes, preferredTier);
  const onboardRequest: OnboardUserRequest =
    tier.id === UserTierId.FREE
      ? {
          tierId: tier.id,
          cloudaicompanionProject: undefined,
          metadata: baseMetadata,
        }
      : {
          tierId: tier.id,
          cloudaicompanionProject: explicitProjectId,
          metadata: explicitProjectId
            ? { ...baseMetadata, duetProject: explicitProjectId }
            : baseMetadata,
        };

  let attempt = 0;
  while (attempt < 60) {
    logger.info(
      { attempt, tier: tier.id, explicitProjectId },
      'Calling Code Assist onboardUser',
    );
    const lro = await client.onboardUser(onboardRequest);
    if (lro.done && lro.response?.cloudaicompanionProject?.id) {
      logger.info(
        {
          projectId: lro.response.cloudaicompanionProject.id,
          tier: tier.id,
        },
        'Onboarded account successfully',
      );
      return {
        projectId: lro.response.cloudaicompanionProject.id,
        userTier: tier.id,
      };
    }
    await delay(5000);
    attempt++;
  }

  if (explicitProjectId) {
    return {
      projectId: explicitProjectId,
      userTier: tier.id,
    };
  }
  logger.error(
    { explicitProjectId },
    'Failed to obtain Cloud Project ID after onboarding attempts',
  );
  throw new HttpError(
    'Gemini account requires setting GOOGLE_CLOUD_PROJECT or GOOGLE_CLOUD_PROJECT_ID',
    400,
  );
}

function getOnboardTier(
  res: LoadCodeAssistResponse,
  preferredTier?: UserTierId,
) {
  const allowed = res.allowedTiers ?? [];
  if (preferredTier) {
    const forced = allowed.find((tier) => tier.id === preferredTier);
    if (forced) {
      return forced;
    }
    return {
      id: preferredTier,
      name: preferredTier,
    };
  }
  const preferred = allowed.find((tier) => tier.id === UserTierId.STANDARD);
  if (preferred) {
    return preferred;
  }
  for (const tier of allowed) {
    if (tier.isDefault) {
      return tier;
    }
  }
  return {
    id: UserTierId.LEGACY,
    name: 'legacy',
  };
}
