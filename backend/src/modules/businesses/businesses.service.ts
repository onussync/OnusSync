import type { TenantContext } from '../../types/express.js';
import { HttpError } from '../../utils/http-error.js';
import { listUserMemberships, type UserMembershipSummary } from '../auth/auth.repository.js';
import {
  archiveLocationForTenant,
  createBusinessWithOwner,
  createLocationForTenant,
  findBusinessProfileById,
  findLocationForTenant,
  getLaunchChecklistCounts,
  listLocationsForTenant,
  listMembersForTenant,
  updateBusinessProfile,
  updateLocationForTenant,
} from './businesses.repository.js';
import type {
  BusinessLocation,
  BusinessMemberSummary,
  BusinessProfile,
  CreateBusinessInput,
  CreateLocationInput,
  UpdateBusinessInput,
  UpdateLocationInput,
} from './businesses.types.js';

export async function getBusinessesForUser(userId: string): Promise<UserMembershipSummary[]> {
  return listUserMemberships(userId);
}

export async function createBusinessProfileForUser(
  userId: string,
  input: CreateBusinessInput,
) {
  return createBusinessWithOwner(userId, input);
}

export async function getTenantBusinessProfile(tenant: TenantContext): Promise<BusinessProfile> {
  const business = await findBusinessProfileById(tenant.businessId);

  if (!business) {
    throw new HttpError(403, 'TENANT_ACCESS_DENIED', 'You do not have access to this business.');
  }

  return business;
}

export async function updateTenantBusinessProfile(
  tenant: TenantContext,
  input: UpdateBusinessInput,
): Promise<BusinessProfile> {
  const updated = await updateBusinessProfile(tenant.businessId, input);

  if (!updated) {
    throw new HttpError(403, 'TENANT_ACCESS_DENIED', 'You do not have access to this business.');
  }

  return updated;
}

export async function getTenantLocations(
  tenant: TenantContext,
  includeArchived = false,
): Promise<BusinessLocation[]> {
  return listLocationsForTenant(tenant.businessId, includeArchived);
}

export async function getTenantLocationById(
  tenant: TenantContext,
  locationId: string,
): Promise<BusinessLocation> {
  const location = await findLocationForTenant(tenant.businessId, locationId);

  if (!location) {
    throw new HttpError(404, 'LOCATION_NOT_FOUND', 'Business location not found.');
  }

  return location;
}

export async function createTenantLocation(
  tenant: TenantContext,
  input: CreateLocationInput,
): Promise<BusinessLocation> {
  return createLocationForTenant(tenant.businessId, input);
}

export async function updateTenantLocation(
  tenant: TenantContext,
  locationId: string,
  input: UpdateLocationInput,
): Promise<BusinessLocation> {
  const result = await updateLocationForTenant(tenant.businessId, locationId, input);

  if (result.status === 'not_found') {
    throw new HttpError(404, 'LOCATION_NOT_FOUND', 'Business location not found.');
  }

  if (result.status === 'archived') {
    throw new HttpError(409, 'LOCATION_ARCHIVED', 'Archived locations cannot be modified.');
  }

  return result.location;
}

export async function archiveTenantLocation(
  tenant: TenantContext,
  locationId: string,
): Promise<BusinessLocation> {
  const result = await archiveLocationForTenant(tenant.businessId, locationId);

  if (result.status === 'not_found') {
    throw new HttpError(404, 'LOCATION_NOT_FOUND', 'Business location not found.');
  }

  if (result.status === 'already_archived') {
    throw new HttpError(409, 'LOCATION_ALREADY_ARCHIVED', 'Business location is already archived.');
  }

  return result.location;
}

export async function getTenantMembers(tenant: TenantContext): Promise<BusinessMemberSummary[]> {
  return listMembersForTenant(tenant.businessId);
}

export interface LaunchChecklistStep {
  key:
    | 'account_created'
    | 'business_configured'
    | 'assistant_created'
    | 'knowledge_base_ready'
    | 'chatbot_configured'
    | 'website_integration_verified'
    | 'test_conversation_successful'
    | 'chatbot_live';
  stepNumber: number;
  title: string;
  description: string;
  completed: boolean;
  detail: string;
}

export interface LaunchChecklistResult {
  businessId: string;
  completedCount: number;
  totalCount: number;
  isLive: boolean;
  steps: LaunchChecklistStep[];
}

export async function getTenantLaunchChecklist(
  tenant: TenantContext,
  userId: string,
): Promise<LaunchChecklistResult> {
  const counts = await getLaunchChecklistCounts(tenant.businessId, userId);

  const accountCreated = counts.hasAccountCredentials;
  const businessConfigured = counts.businessConfigured;
  const assistantCreated = counts.publishedAssistantsCount > 0;
  const knowledgeBaseReady = counts.indexedDocumentsCount > 0;
  const chatbotConfigured = counts.activeInstallationsCount > 0;
  const websiteIntegrationVerified = counts.verifiedVisitorSessionsCount > 0;
  const testConversationSuccessful = counts.successfulTestConversationsCount > 0;
  const chatbotLive =
    accountCreated &&
    businessConfigured &&
    assistantCreated &&
    knowledgeBaseReady &&
    chatbotConfigured &&
    websiteIntegrationVerified &&
    testConversationSuccessful &&
    counts.liveReadyInstallationsCount > 0;

  const steps: LaunchChecklistStep[] = [
    {
      key: 'account_created',
      stepNumber: 1,
      title: 'Account Created',
      description: 'Verified user account with active workspace membership.',
      completed: accountCreated,
      detail: accountCreated ? 'Active owner or staff credentials verified.' : 'Account credentials not verified.',
    },
    {
      key: 'business_configured',
      stepNumber: 2,
      title: 'Business Configured',
      description: 'Business profile, contact details, or operating hours saved.',
      completed: businessConfigured,
      detail: businessConfigured ? 'Business profile configured.' : 'Add a description, contact info, or opening hours.',
    },
    {
      key: 'assistant_created',
      stepNumber: 3,
      title: 'AI Assistant Created',
      description: 'At least one AI assistant configured and published.',
      completed: assistantCreated,
      detail: assistantCreated
        ? `${counts.publishedAssistantsCount} published assistant${counts.publishedAssistantsCount === 1 ? '' : 's'}.`
        : 'Create and publish an assistant version.',
    },
    {
      key: 'knowledge_base_ready',
      stepNumber: 4,
      title: 'Knowledge Base Ready',
      description: 'At least one document uploaded, chunked, and indexed in Qdrant.',
      completed: knowledgeBaseReady,
      detail: knowledgeBaseReady
        ? `${counts.indexedDocumentsCount} indexed document${counts.indexedDocumentsCount === 1 ? '' : 's'}.`
        : 'Upload and index at least one knowledge document.',
    },
    {
      key: 'chatbot_configured',
      stepNumber: 5,
      title: 'Chatbot Configured',
      description: 'Active website widget installation with allowed website origins.',
      completed: chatbotConfigured,
      detail: chatbotConfigured
        ? `${counts.activeInstallationsCount} active widget installation${counts.activeInstallationsCount === 1 ? '' : 's'}.`
        : 'Create a widget installation with allowed origins.',
    },
    {
      key: 'website_integration_verified',
      stepNumber: 6,
      title: 'Website Integration Verified',
      description: 'Visitor widget session handshake verified from an allowed origin.',
      completed: websiteIntegrationVerified,
      detail: websiteIntegrationVerified
        ? `${counts.verifiedVisitorSessionsCount} verified visitor session${counts.verifiedVisitorSessionsCount === 1 ? '' : 's'}.`
        : 'Embed the widget on an allowed origin and open the chat launcher.',
    },
    {
      key: 'test_conversation_successful',
      stepNumber: 7,
      title: 'Test Conversation Successful',
      description: 'At least one conversation with an AI assistant response.',
      completed: testConversationSuccessful,
      detail: testConversationSuccessful
        ? `${counts.successfulTestConversationsCount} conversation${counts.successfulTestConversationsCount === 1 ? '' : 's'} with AI replies.`
        : 'Run a test conversation in Playground or the embedded widget.',
    },
    {
      key: 'chatbot_live',
      stepNumber: 8,
      title: 'Chatbot Live',
      description: 'All prerequisites verified and widget linked to a published assistant.',
      completed: chatbotLive,
      detail: chatbotLive ? 'Chatbot is live and ready for visitors.' : 'Complete all previous steps to go live.',
    },
  ];

  return {
    businessId: tenant.businessId,
    completedCount: steps.filter((step) => step.completed).length,
    totalCount: steps.length,
    isLive: chatbotLive,
    steps,
  };
}
