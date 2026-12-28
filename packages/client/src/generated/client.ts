import type {
  HealthGetOutput,
  LocationGetInput,
  LocationGetOutput,
  AgentsListInput,
  AgentsListOutput,
  SessionsListInput,
  SessionsListOutput,
  SessionsCreateInput,
  SessionsCreateOutput,
  SessionsActiveOutput,
  SessionsGetInput,
  SessionsGetOutput,
  SessionsSwitchAgentInput,
  SessionsSwitchAgentOutput,
  SessionsSwitchModelInput,
  SessionsSwitchModelOutput,
  SessionsPromptInput,
  SessionsPromptOutput,
  SessionsCommandInput,
  SessionsCommandOutput,
  SessionsUpdateInput,
  SessionsUpdateOutput,
  SessionsDeleteInput,
  SessionsDeleteOutput,
  SessionsTodoInput,
  SessionsTodoOutput,
  SessionsDiffInput,
  SessionsDiffOutput,
  SessionsCompactInput,
  SessionsCompactOutput,
  SessionsCancelInput,
  SessionsCancelOutput,
  SessionsWaitInput,
  SessionsWaitOutput,
  SessionsStageInput,
  SessionsStageOutput,
  SessionsClearInput,
  SessionsClearOutput,
  SessionsCommitInput,
  SessionsCommitOutput,
  SessionsContextInput,
  SessionsContextOutput,
  SessionsHistoryInput,
  SessionsHistoryOutput,
  SessionsEventsInput,
  SessionsEventsOutput,
  SessionsInterruptInput,
  SessionsInterruptOutput,
  SessionsMessageInput,
  SessionsMessageOutput,
  SessionsWorkrunInput,
  SessionsWorkrunOutput,
  SessionsPauseInput,
  SessionsPauseOutput,
  SessionsResumeInput,
  SessionsResumeOutput,
  MessagesListInput,
  MessagesListOutput,
  ModelsListInput,
  ModelsListOutput,
  ProvidersListInput,
  ProvidersListOutput,
  ProvidersGetInput,
  ProvidersGetOutput,
  IntegrationsListInput,
  IntegrationsListOutput,
  IntegrationsGetInput,
  IntegrationsGetOutput,
  IntegrationsConnectKeyInput,
  IntegrationsConnectKeyOutput,
  IntegrationsConnectOauthInput,
  IntegrationsConnectOauthOutput,
  IntegrationsAttemptStatusInput,
  IntegrationsAttemptStatusOutput,
  IntegrationsAttemptCompleteInput,
  IntegrationsAttemptCompleteOutput,
  IntegrationsAttemptCancelInput,
  IntegrationsAttemptCancelOutput,
  CredentialsUpdateInput,
  CredentialsUpdateOutput,
  CredentialsRemoveInput,
  CredentialsRemoveOutput,
  PermissionsListRequestsInput,
  PermissionsListRequestsOutput,
  PermissionsListSavedInput,
  PermissionsListSavedOutput,
  PermissionsRemoveSavedInput,
  PermissionsRemoveSavedOutput,
  PermissionsCreateInput,
  PermissionsCreateOutput,
  PermissionsListInput,
  PermissionsListOutput,
  PermissionsGetInput,
  PermissionsGetOutput,
  PermissionsReplyInput,
  PermissionsReplyOutput,
  FilesListInput,
  FilesListOutput,
  FilesFindInput,
  FilesFindOutput,
  CommandsListInput,
  CommandsListOutput,
  SkillsListInput,
  SkillsListOutput,
  EventsSubscribeOutput,
  PtysListInput,
  PtysListOutput,
  PtysCreateInput,
  PtysCreateOutput,
  PtysGetInput,
  PtysGetOutput,
  PtysUpdateInput,
  PtysUpdateOutput,
  PtysRemoveInput,
  PtysRemoveOutput,
  QuestionsListRequestsInput,
  QuestionsListRequestsOutput,
  QuestionsListInput,
  QuestionsListOutput,
  QuestionsReplyInput,
  QuestionsReplyOutput,
  QuestionsRejectInput,
  QuestionsRejectOutput,
  ReferencesListInput,
  ReferencesListOutput,
  ProjectCopiesCreateInput,
  ProjectCopiesCreateOutput,
  ProjectCopiesRemoveInput,
  ProjectCopiesRemoveOutput,
  ProjectCopiesRefreshInput,
  ProjectCopiesRefreshOutput,
  ServerNovelListInput,
  ServerNovelListOutput,
  ServerNovelPendingSummaryInput,
  ServerNovelPendingSummaryOutput,
  ServerNovelCreateInput,
  ServerNovelCreateOutput,
  ServerNovelForSessionInput,
  ServerNovelForSessionOutput,
  ServerNovelSessionBindingsInput,
  ServerNovelSessionBindingsOutput,
  ServerNovelWritingBatchInput,
  ServerNovelWritingBatchOutput,
  ServerNovelWritingBatchCancelInput,
  ServerNovelWritingBatchCancelOutput,
  ServerNovelDetailInput,
  ServerNovelDetailOutput,
  ServerNovelVolumesInput,
  ServerNovelVolumesOutput,
  ServerNovelChaptersInput,
  ServerNovelChaptersOutput,
  ServerNovelChapterInput,
  ServerNovelChapterOutput,
  ServerNovelChapterVersionsInput,
  ServerNovelChapterVersionsOutput,
  ServerNovelChapterReviewsInput,
  ServerNovelChapterReviewsOutput,
  ServerNovelRollbackInput,
  ServerNovelRollbackOutput,
  ServerNovelUpdateContentInput,
  ServerNovelUpdateContentOutput,
  ServerNovelApprovalInput,
  ServerNovelApprovalOutput,
  ServerNovelCharactersInput,
  ServerNovelCharactersOutput,
  ServerNovelPlotThreadsInput,
  ServerNovelPlotThreadsOutput,
  ServerNovelForeshadowingInput,
  ServerNovelForeshadowingOutput,
  ServerNovelWorldEntriesInput,
  ServerNovelWorldEntriesOutput,
  ServerNovelOutlineInput,
  ServerNovelOutlineOutput,
  ServerNovelUpdateOutlineInput,
  ServerNovelUpdateOutlineOutput,
  ServerNovelExportInput,
  ServerNovelExportOutput,
  ServerNovelDeleteChapterInput,
  ServerNovelDeleteChapterOutput,
  ServerNovelCreateVolumeInput,
  ServerNovelCreateVolumeOutput,
  ServerNovelUpdateVolumeInput,
  ServerNovelUpdateVolumeOutput,
  ServerNovelDeleteVolumeInput,
  ServerNovelDeleteVolumeOutput,
  ServerNovelRestoreVersionInput,
  ServerNovelRestoreVersionOutput,
  ServerNovelMoveChapterInput,
  ServerNovelMoveChapterOutput,
  ServerNovelUpdateChapterInput,
  ServerNovelUpdateChapterOutput,
  ServerNovelRelationshipsInput,
  ServerNovelRelationshipsOutput,
  ServerNovelCreateRelationshipInput,
  ServerNovelCreateRelationshipOutput,
  ServerNovelUpdateRelationshipInput,
  ServerNovelUpdateRelationshipOutput,
  ServerNovelDeleteRelationshipInput,
  ServerNovelDeleteRelationshipOutput,
  ServerNovelCharacterStatesInput,
  ServerNovelCharacterStatesOutput,
  ServerNovelAllCharacterStatesInput,
  ServerNovelAllCharacterStatesOutput,
  ServerNovelCreateCharacterStateInput,
  ServerNovelCreateCharacterStateOutput,
  ServerNovelUpdateCharacterStateInput,
  ServerNovelUpdateCharacterStateOutput,
  ServerNovelDeleteCharacterStateInput,
  ServerNovelDeleteCharacterStateOutput,
  ServerNovelStyleGuideInput,
  ServerNovelStyleGuideOutput,
  ServerNovelUpdateStyleGuideInput,
  ServerNovelUpdateStyleGuideOutput,
  ServerNovelSoulInput,
  ServerNovelSoulOutput,
  ServerNovelUpdateSoulInput,
  ServerNovelUpdateSoulOutput,
  ServerNovelSearchInput,
  ServerNovelSearchOutput,
  ServerNovelTensionInput,
  ServerNovelTensionOutput,
  ServerNovelAiArtifactsInput,
  ServerNovelAiArtifactsOutput,
  ServerNovelBindInput,
  ServerNovelBindOutput,
  ServerNovelCreateChapterInput,
  ServerNovelCreateChapterOutput,
  ServerNovelUpdateInput,
  ServerNovelUpdateOutput,
  ServerNovelDeleteInput,
  ServerNovelDeleteOutput,
  ServerNovelCreateCharacterInput,
  ServerNovelCreateCharacterOutput,
  ServerNovelUpdateCharacterInput,
  ServerNovelUpdateCharacterOutput,
  ServerNovelDeleteCharacterInput,
  ServerNovelDeleteCharacterOutput,
  ServerNovelCreateTensionInput,
  ServerNovelCreateTensionOutput,
  ServerNovelUpdateTensionInput,
  ServerNovelUpdateTensionOutput,
  ServerNovelDeleteTensionInput,
  ServerNovelDeleteTensionOutput,
  ServerNovelCreatePlotThreadInput,
  ServerNovelCreatePlotThreadOutput,
  ServerNovelUpdatePlotThreadInput,
  ServerNovelUpdatePlotThreadOutput,
  ServerNovelDeletePlotThreadInput,
  ServerNovelDeletePlotThreadOutput,
  ServerNovelCreateForeshadowingInput,
  ServerNovelCreateForeshadowingOutput,
  ServerNovelUpdateForeshadowingInput,
  ServerNovelUpdateForeshadowingOutput,
  ServerNovelDeleteForeshadowingInput,
  ServerNovelDeleteForeshadowingOutput,
  ServerNovelCreateWorldEntryInput,
  ServerNovelCreateWorldEntryOutput,
  ServerNovelUpdateWorldEntryInput,
  ServerNovelUpdateWorldEntryOutput,
  ServerNovelDeleteWorldEntryInput,
  ServerNovelDeleteWorldEntryOutput,
  ServerNovelStructureInput,
  ServerNovelStructureOutput,
  ServerNovelArcsInput,
  ServerNovelArcsOutput,
  ServerNovelCreateArcInput,
  ServerNovelCreateArcOutput,
  ServerNovelUpdateArcInput,
  ServerNovelUpdateArcOutput,
  ServerNovelDeleteArcInput,
  ServerNovelDeleteArcOutput,
  ServerNovelArcBeatsInput,
  ServerNovelArcBeatsOutput,
  ServerNovelCreateBeatInput,
  ServerNovelCreateBeatOutput,
  ServerNovelUpdateBeatInput,
  ServerNovelUpdateBeatOutput,
  ServerNovelDeleteBeatInput,
  ServerNovelDeleteBeatOutput,
  ServerNovelVolumeReviewsInput,
  ServerNovelVolumeReviewsOutput,
  ServerNovelCreateVolumeReviewInput,
  ServerNovelCreateVolumeReviewOutput,
  ServerNovelEditorialReportsInput,
  ServerNovelEditorialReportsOutput,
  ServerNovelCreateEditorialReportInput,
  ServerNovelCreateEditorialReportOutput,
  ServerNovelAnnotationsInput,
  ServerNovelAnnotationsOutput,
  ServerNovelCreateAnnotationInput,
  ServerNovelCreateAnnotationOutput,
  ServerNovelUpdateAnnotationInput,
  ServerNovelUpdateAnnotationOutput,
  ServerNovelDeleteAnnotationInput,
  ServerNovelDeleteAnnotationOutput,
  ServerNovelCreateAnnotationRoundInput,
  ServerNovelCreateAnnotationRoundOutput,
  ServerNovelAnnotationRoundsInput,
  ServerNovelAnnotationRoundsOutput,
  ServerNovelUpdateAnnotationRoundInput,
  ServerNovelUpdateAnnotationRoundOutput,
  ServerNovelAnalyzeInput,
  ServerNovelAnalyzeOutput,
  ServerNovelDryRunInput,
  ServerNovelDryRunOutput,
  ServerNovelApplyInput,
  ServerNovelApplyOutput,
  ServerNovelAnalyzeImportInput,
  ServerNovelAnalyzeImportOutput,
  ServerNovelApplyImportInput,
  ServerNovelApplyImportOutput,
  ServerNovelItemsInput,
  ServerNovelItemsOutput,
  ServerNovelCountsInput,
  ServerNovelCountsOutput,
  ServerNovelCandidateAcceptInput,
  ServerNovelCandidateAcceptOutput,
  ServerNovelCandidateRejectInput,
  ServerNovelCandidateRejectOutput,
  ServerNovelCandidateMergeInput,
  ServerNovelCandidateMergeOutput,
  ServerNovelProposalListInput,
  ServerNovelProposalListOutput,
  ServerNovelProposalCountsInput,
  ServerNovelProposalCountsOutput,
  ServerNovelProposalAcceptInput,
  ServerNovelProposalAcceptOutput,
  ServerNovelProposalAcceptBatchInput,
  ServerNovelProposalAcceptBatchOutput,
  ServerNovelProposalRejectInput,
  ServerNovelProposalRejectOutput,
  ServerNovelProposalRevertInput,
  ServerNovelProposalRevertOutput,
  ServerNovelConflictResolveInput,
  ServerNovelConflictResolveOutput,
  ServerNovelStagedAcceptInput,
  ServerNovelStagedAcceptOutput,
  ServerNovelStagedRejectInput,
  ServerNovelStagedRejectOutput,
  ServerNovelBatchInput,
  ServerNovelBatchOutput,
  ServerNovelFactListInput,
  ServerNovelFactListOutput,
  ServerNovelFactCountsInput,
  ServerNovelFactCountsOutput,
  ServerNovelMemoryMaintenanceInput,
  ServerNovelMemoryMaintenanceOutput,
  ServerNovelFactCreateInput,
  ServerNovelFactCreateOutput,
  ServerNovelFactEditInput,
  ServerNovelFactEditOutput,
  ServerNovelFactApproveInput,
  ServerNovelFactApproveOutput,
  ServerNovelFactRetireInput,
  ServerNovelFactRetireOutput,
  ServerNovelFactUnmergeInput,
  ServerNovelFactUnmergeOutput,
  ServerNovelCanvasLayoutInput,
  ServerNovelCanvasLayoutOutput,
  ServerNovelUpsertCanvasLayoutInput,
  ServerNovelUpsertCanvasLayoutOutput,
  ServerNovelCreateWorldMapInput,
  ServerNovelCreateWorldMapOutput,
  ServerNovelActiveWorldMapInput,
  ServerNovelActiveWorldMapOutput,
  ServerNovelDraftWorldMapInput,
  ServerNovelDraftWorldMapOutput,
  ServerNovelUpdateWorldMapInput,
  ServerNovelUpdateWorldMapOutput,
  ServerNovelDeleteWorldMapInput,
  ServerNovelDeleteWorldMapOutput,
  ServerNovelPromoteWorldMapInput,
  ServerNovelPromoteWorldMapOutput,
  ServerNovelCreateWorldMapFeatureInput,
  ServerNovelCreateWorldMapFeatureOutput,
  ServerNovelUpdateWorldMapFeatureInput,
  ServerNovelUpdateWorldMapFeatureOutput,
  ServerNovelDeleteWorldMapFeatureInput,
  ServerNovelDeleteWorldMapFeatureOutput,
  ServerNovelCreateCharacterMapPinInput,
  ServerNovelCreateCharacterMapPinOutput,
  ServerNovelUpdateCharacterMapPinInput,
  ServerNovelUpdateCharacterMapPinOutput,
  ServerNovelDeleteCharacterMapPinInput,
  ServerNovelDeleteCharacterMapPinOutput,
  ServerNovelSaveBookMetaInput,
  ServerNovelSaveBookMetaOutput,
  ServerNovelSyncStatusInput,
  ServerNovelSyncStatusOutput,
  ServerNovelSyncRetryInput,
  ServerNovelSyncRetryOutput,
  ServerNovelUpgradeStatusInput,
  ServerNovelUpgradeStatusOutput,
  ServerNovelUpgradeStartInput,
  ServerNovelUpgradeStartOutput,
  ServerNovelUpgradeProgressInput,
  ServerNovelUpgradeProgressOutput,
  ServerNovelUpgradePauseInput,
  ServerNovelUpgradePauseOutput,
  ServerNovelUpgradeResumeInput,
  ServerNovelUpgradeResumeOutput,
  ServerNovelImageListInput,
  ServerNovelImageListOutput,
  ServerNovelUploadInput,
  ServerNovelUploadOutput,
  ServerNovelReadInput,
  ServerNovelReadOutput,
  ServerNovelUpdateNoteInput,
  ServerNovelUpdateNoteOutput,
  ServerNovelReorderInput,
  ServerNovelReorderOutput,
  ServerNovelRemoveInput,
  ServerNovelRemoveOutput,
  NovelModesGetInput,
  NovelModesGetOutput,
  NovelModesSetInput,
  NovelModesSetOutput,
  ServerTechniqueListInput,
  ServerTechniqueListOutput,
  ServerTechniqueCreateInput,
  ServerTechniqueCreateOutput,
  ServerTechniqueConfigInput,
  ServerTechniqueConfigOutput,
  ServerTechniqueSetConfigInput,
  ServerTechniqueSetConfigOutput,
  ServerTechniqueRescopeInput,
  ServerTechniqueRescopeOutput,
  ServerTechniqueDetailInput,
  ServerTechniqueDetailOutput,
  ServerTechniqueUpdateInput,
  ServerTechniqueUpdateOutput,
  ServerTechniqueDeleteInput,
  ServerTechniqueDeleteOutput,
  ServerSyncStatusOutput,
  ServerSyncTestInput,
  ServerSyncTestOutput,
  ServerSyncSaveInput,
  ServerSyncSaveOutput,
  ServerSyncRemoveOutput,
  ServerSyncSetInput,
  ServerSyncSetOutput,
  ServerSyncRunOutput,
  ServerSyncResolveInput,
  ServerSyncResolveOutput,
  ServerSoulGlobalOutput,
  ServerSoulUpdateGlobalInput,
  ServerSoulUpdateGlobalOutput,
} from "./types"
import { ClientError } from "./client-error"

export interface ClientOptions {
  readonly baseUrl: string
  readonly fetch?: typeof globalThis.fetch
  readonly headers?: HeadersInit
}

export interface RequestOptions {
  readonly signal?: AbortSignal
  readonly headers?: HeadersInit
}

interface RequestDescriptor {
  readonly method: string
  readonly path: string
  readonly query?: Record<string, unknown>
  readonly headers?: Record<string, unknown>
  readonly body?: unknown
  readonly successStatus: number
  readonly declaredStatuses: ReadonlyArray<number>
  readonly empty: boolean
}

export function make(options: ClientOptions) {
  const fetch = options.fetch ?? globalThis.fetch

  const prepare = (descriptor: RequestDescriptor, requestOptions?: RequestOptions) => {
    const url = new URL(descriptor.path, options.baseUrl)
    for (const [key, value] of Object.entries(descriptor.query ?? {})) appendQuery(url.searchParams, key, value)
    const headers = new Headers(options.headers)
    for (const [key, value] of Object.entries(descriptor.headers ?? {})) {
      if (value !== undefined && value !== null) headers.set(key, String(value))
    }
    for (const [key, value] of new Headers(requestOptions?.headers)) headers.set(key, value)
    if (descriptor.body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json")
    return {
      url,
      init: {
        method: descriptor.method,
        signal: requestOptions?.signal,
        headers,
        body: descriptor.body === undefined ? undefined : JSON.stringify(descriptor.body),
      } satisfies RequestInit,
    }
  }

  const execute = async (descriptor: RequestDescriptor, requestOptions?: RequestOptions) => {
    try {
      const prepared = prepare(descriptor, requestOptions)
      return await fetch(prepared.url, prepared.init)
    } catch (cause) {
      throw new ClientError("Transport", { cause })
    }
  }

  const responseError = async (response: Response, descriptor: RequestDescriptor): Promise<never> => {
    if (descriptor.declaredStatuses.includes(response.status)) throw await json(response)
    try {
      await response.body?.cancel()
    } catch {}
    throw new ClientError("UnexpectedStatus", { cause: { status: response.status } })
  }

  const request = async <A>(descriptor: RequestDescriptor, requestOptions?: RequestOptions): Promise<A> => {
    const response = await execute(descriptor, requestOptions)
    if (response.status !== descriptor.successStatus) return responseError(response, descriptor)
    if (descriptor.empty) {
      try {
        await response.body?.cancel()
      } catch {}
      return undefined as A
    }
    return (await json(response)) as A
  }

  const sse = <A>(descriptor: RequestDescriptor, requestOptions?: RequestOptions): AsyncIterable<A> => ({
    async *[Symbol.asyncIterator]() {
      const response = await execute(descriptor, requestOptions)
      if (response.status !== descriptor.successStatus) await responseError(response, descriptor)
      if (!isContentType(response, "text/event-stream")) {
        try {
          await response.body?.cancel()
        } catch {}
        throw new ClientError("UnsupportedContentType")
      }
      if (response.body === null) throw new ClientError("MalformedResponse")
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ""
      try {
        while (true) {
          let next
          try {
            next = await reader.read()
          } catch (cause) {
            throw new ClientError("Transport", { cause })
          }
          buffer += decoder.decode(next.value, { stream: !next.done })
          if (buffer.length > 1_048_576) throw new ClientError("MalformedResponse")
          const trailingCarriageReturn = !next.done && buffer.endsWith("\r")
          if (trailingCarriageReturn) buffer = buffer.slice(0, -1)
          buffer = buffer.replaceAll("\r\n", "\n").replaceAll("\r", "\n")
          if (trailingCarriageReturn) buffer += "\r"
          if (next.done && buffer !== "") buffer += "\n\n"
          let boundary = buffer.indexOf("\n\n")
          while (boundary >= 0) {
            const block = buffer.slice(0, boundary)
            buffer = buffer.slice(boundary + 2)
            const data = block
              .split("\n")
              .flatMap((line) => (line.startsWith("data:") ? [line.slice(5).trimStart()] : []))
              .join("\n")
            if (data !== "") {
              try {
                yield JSON.parse(data) as A
              } catch (cause) {
                throw new ClientError("MalformedResponse", { cause })
              }
            }
            boundary = buffer.indexOf("\n\n")
          }
          if (next.done) return
        }
      } finally {
        try {
          await reader.cancel()
        } catch {}
        reader.releaseLock()
      }
    },
  })

  return {
    health: {
      get: (requestOptions?: RequestOptions) =>
        request<HealthGetOutput>(
          { method: "GET", path: `/api/health`, successStatus: 200, declaredStatuses: [401, 400], empty: false },
          requestOptions,
        ),
    },
    location: {
      get: (input?: LocationGetInput, requestOptions?: RequestOptions) =>
        request<LocationGetOutput>(
          {
            method: "GET",
            path: `/api/location`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ),
    },
    agents: {
      list: (input?: AgentsListInput, requestOptions?: RequestOptions) =>
        request<AgentsListOutput>(
          {
            method: "GET",
            path: `/api/agent`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ),
    },
    sessions: {
      list: (input?: SessionsListInput, requestOptions?: RequestOptions) =>
        request<SessionsListOutput>(
          {
            method: "GET",
            path: `/api/session`,
            query: {
              workspace: input?.["workspace"],
              limit: input?.["limit"],
              order: input?.["order"],
              roots: input?.["roots"],
              archived: input?.["archived"],
              search: input?.["search"],
              directory: input?.["directory"],
              project: input?.["project"],
              subpath: input?.["subpath"],
              cursor: input?.["cursor"],
            },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      create: (input?: SessionsCreateInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: SessionsCreateOutput }>(
          {
            method: "POST",
            path: `/api/session`,
            body: {
              id: input?.["id"],
              agent: input?.["agent"],
              model: input?.["model"],
              location: input?.["location"],
            },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      active: (requestOptions?: RequestOptions) =>
        request<{ readonly data: SessionsActiveOutput }>(
          {
            method: "GET",
            path: `/api/session/active`,
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      get: (input: SessionsGetInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: SessionsGetOutput }>(
          {
            method: "GET",
            path: `/api/session/${encodeURIComponent(input.sessionID)}`,
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      switchAgent: (input: SessionsSwitchAgentInput, requestOptions?: RequestOptions) =>
        request<SessionsSwitchAgentOutput>(
          {
            method: "POST",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/agent`,
            body: { agent: input["agent"] },
            successStatus: 204,
            declaredStatuses: [404, 400, 401],
            empty: true,
          },
          requestOptions,
        ),
      switchModel: (input: SessionsSwitchModelInput, requestOptions?: RequestOptions) =>
        request<SessionsSwitchModelOutput>(
          {
            method: "POST",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/model`,
            body: { model: input["model"] },
            successStatus: 204,
            declaredStatuses: [404, 400, 401],
            empty: true,
          },
          requestOptions,
        ),
      prompt: (input: SessionsPromptInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: SessionsPromptOutput }>(
          {
            method: "POST",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/prompt`,
            body: { id: input["id"], prompt: input["prompt"], delivery: input["delivery"], resume: input["resume"] },
            successStatus: 200,
            declaredStatuses: [409, 404, 400, 401],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      command: (input: SessionsCommandInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: SessionsCommandOutput }>(
          {
            method: "POST",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/command`,
            body: {
              id: input["id"],
              command: input["command"],
              arguments: input["arguments"],
              resume: input["resume"],
            },
            successStatus: 200,
            declaredStatuses: [404, 409, 400, 401],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      update: (input: SessionsUpdateInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: SessionsUpdateOutput }>(
          {
            method: "PATCH",
            path: `/api/session/${encodeURIComponent(input.sessionID)}`,
            body: { title: input["title"], time: input["time"] },
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      delete: (input: SessionsDeleteInput, requestOptions?: RequestOptions) =>
        request<SessionsDeleteOutput>(
          {
            method: "DELETE",
            path: `/api/session/${encodeURIComponent(input.sessionID)}`,
            successStatus: 204,
            declaredStatuses: [400, 404, 401],
            empty: true,
          },
          requestOptions,
        ),
      todo: (input: SessionsTodoInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: SessionsTodoOutput }>(
          {
            method: "GET",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/todo`,
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      diff: (input: SessionsDiffInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: SessionsDiffOutput }>(
          {
            method: "GET",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/diff`,
            successStatus: 200,
            declaredStatuses: [404, 500, 400, 401],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      compact: (input: SessionsCompactInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: SessionsCompactOutput }>(
          {
            method: "POST",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/compact`,
            successStatus: 200,
            declaredStatuses: [404, 503, 500, 400, 401],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      cancel: (input: SessionsCancelInput, requestOptions?: RequestOptions) =>
        request<SessionsCancelOutput>(
          {
            method: "POST",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/compact/cancel`,
            body: { messageID: input["messageID"] },
            successStatus: 204,
            declaredStatuses: [404, 500, 400, 401],
            empty: true,
          },
          requestOptions,
        ),
      wait: (input: SessionsWaitInput, requestOptions?: RequestOptions) =>
        request<SessionsWaitOutput>(
          {
            method: "POST",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/wait`,
            successStatus: 204,
            declaredStatuses: [404, 503, 400, 401],
            empty: true,
          },
          requestOptions,
        ),
      stage: (input: SessionsStageInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: SessionsStageOutput }>(
          {
            method: "POST",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/revert/stage`,
            body: { messageID: input["messageID"], files: input["files"] },
            successStatus: 200,
            declaredStatuses: [404, 500, 400, 401],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      clear: (input: SessionsClearInput, requestOptions?: RequestOptions) =>
        request<SessionsClearOutput>(
          {
            method: "POST",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/revert/clear`,
            successStatus: 204,
            declaredStatuses: [404, 500, 400, 401],
            empty: true,
          },
          requestOptions,
        ),
      commit: (input: SessionsCommitInput, requestOptions?: RequestOptions) =>
        request<SessionsCommitOutput>(
          {
            method: "POST",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/revert/commit`,
            successStatus: 204,
            declaredStatuses: [404, 400, 401],
            empty: true,
          },
          requestOptions,
        ),
      context: (input: SessionsContextInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: SessionsContextOutput }>(
          {
            method: "GET",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/context`,
            successStatus: 200,
            declaredStatuses: [404, 500, 400, 401],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      history: (input: SessionsHistoryInput, requestOptions?: RequestOptions) =>
        request<SessionsHistoryOutput>(
          {
            method: "GET",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/history`,
            query: { limit: input["limit"], after: input["after"] },
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ),
      events: (input: SessionsEventsInput, requestOptions?: RequestOptions): AsyncIterable<SessionsEventsOutput> =>
        sse<SessionsEventsOutput>(
          {
            method: "GET",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/event`,
            query: { after: input["after"] },
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ),
      interrupt: (input: SessionsInterruptInput, requestOptions?: RequestOptions) =>
        request<SessionsInterruptOutput>(
          {
            method: "POST",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/interrupt`,
            successStatus: 204,
            declaredStatuses: [404, 400, 401],
            empty: true,
          },
          requestOptions,
        ),
      message: (input: SessionsMessageInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: SessionsMessageOutput }>(
          {
            method: "GET",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/message/${encodeURIComponent(input.messageID)}`,
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      workrun: (input: SessionsWorkrunInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: SessionsWorkrunOutput }>(
          {
            method: "GET",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/workrun`,
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      pause: (input: SessionsPauseInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: SessionsPauseOutput }>(
          {
            method: "POST",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/workrun/pause`,
            successStatus: 200,
            declaredStatuses: [409, 404, 400, 401],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      resume: (input: SessionsResumeInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: SessionsResumeOutput }>(
          {
            method: "POST",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/workrun/resume`,
            successStatus: 200,
            declaredStatuses: [409, 404, 400, 401],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
    },
    messages: {
      list: (input: MessagesListInput, requestOptions?: RequestOptions) =>
        request<MessagesListOutput>(
          {
            method: "GET",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/message`,
            query: { limit: input["limit"], order: input["order"], cursor: input["cursor"] },
            successStatus: 200,
            declaredStatuses: [400, 404, 500, 401],
            empty: false,
          },
          requestOptions,
        ),
    },
    models: {
      list: (input?: ModelsListInput, requestOptions?: RequestOptions) =>
        request<ModelsListOutput>(
          {
            method: "GET",
            path: `/api/model`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
    },
    providers: {
      list: (input?: ProvidersListInput, requestOptions?: RequestOptions) =>
        request<ProvidersListOutput>(
          {
            method: "GET",
            path: `/api/provider`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      get: (input: ProvidersGetInput, requestOptions?: RequestOptions) =>
        request<ProvidersGetOutput>(
          {
            method: "GET",
            path: `/api/provider/${encodeURIComponent(input.providerID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
    },
    integrations: {
      list: (input?: IntegrationsListInput, requestOptions?: RequestOptions) =>
        request<IntegrationsListOutput>(
          {
            method: "GET",
            path: `/api/integration`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ),
      get: (input: IntegrationsGetInput, requestOptions?: RequestOptions) =>
        request<IntegrationsGetOutput>(
          {
            method: "GET",
            path: `/api/integration/${encodeURIComponent(input.integrationID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ),
      connectKey: (input: IntegrationsConnectKeyInput, requestOptions?: RequestOptions) =>
        request<IntegrationsConnectKeyOutput>(
          {
            method: "POST",
            path: `/api/integration/${encodeURIComponent(input.integrationID)}/connect/key`,
            query: { location: input["location"] },
            body: { key: input["key"], label: input["label"] },
            successStatus: 204,
            declaredStatuses: [400, 401],
            empty: true,
          },
          requestOptions,
        ),
      connectOauth: (input: IntegrationsConnectOauthInput, requestOptions?: RequestOptions) =>
        request<IntegrationsConnectOauthOutput>(
          {
            method: "POST",
            path: `/api/integration/${encodeURIComponent(input.integrationID)}/connect/oauth`,
            query: { location: input["location"] },
            body: { methodID: input["methodID"], inputs: input["inputs"], label: input["label"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      attemptStatus: (input: IntegrationsAttemptStatusInput, requestOptions?: RequestOptions) =>
        request<IntegrationsAttemptStatusOutput>(
          {
            method: "GET",
            path: `/api/integration/attempt/${encodeURIComponent(input.attemptID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ),
      attemptComplete: (input: IntegrationsAttemptCompleteInput, requestOptions?: RequestOptions) =>
        request<IntegrationsAttemptCompleteOutput>(
          {
            method: "POST",
            path: `/api/integration/attempt/${encodeURIComponent(input.attemptID)}/complete`,
            query: { location: input["location"] },
            body: { code: input["code"] },
            successStatus: 204,
            declaredStatuses: [400, 401],
            empty: true,
          },
          requestOptions,
        ),
      attemptCancel: (input: IntegrationsAttemptCancelInput, requestOptions?: RequestOptions) =>
        request<IntegrationsAttemptCancelOutput>(
          {
            method: "DELETE",
            path: `/api/integration/attempt/${encodeURIComponent(input.attemptID)}`,
            query: { location: input["location"] },
            successStatus: 204,
            declaredStatuses: [401, 400],
            empty: true,
          },
          requestOptions,
        ),
    },
    credentials: {
      update: (input: CredentialsUpdateInput, requestOptions?: RequestOptions) =>
        request<CredentialsUpdateOutput>(
          {
            method: "PATCH",
            path: `/api/credential/${encodeURIComponent(input.credentialID)}`,
            query: { location: input["location"] },
            body: { label: input["label"] },
            successStatus: 204,
            declaredStatuses: [401, 400],
            empty: true,
          },
          requestOptions,
        ),
      remove: (input: CredentialsRemoveInput, requestOptions?: RequestOptions) =>
        request<CredentialsRemoveOutput>(
          {
            method: "DELETE",
            path: `/api/credential/${encodeURIComponent(input.credentialID)}`,
            query: { location: input["location"] },
            successStatus: 204,
            declaredStatuses: [401, 400],
            empty: true,
          },
          requestOptions,
        ),
    },
    permissions: {
      listRequests: (input?: PermissionsListRequestsInput, requestOptions?: RequestOptions) =>
        request<PermissionsListRequestsOutput>(
          {
            method: "GET",
            path: `/api/permission/request`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ),
      listSaved: (input?: PermissionsListSavedInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: PermissionsListSavedOutput }>(
          {
            method: "GET",
            path: `/api/permission/saved`,
            query: { projectID: input?.["projectID"] },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      removeSaved: (input: PermissionsRemoveSavedInput, requestOptions?: RequestOptions) =>
        request<PermissionsRemoveSavedOutput>(
          {
            method: "DELETE",
            path: `/api/permission/saved/${encodeURIComponent(input.id)}`,
            successStatus: 204,
            declaredStatuses: [401, 400],
            empty: true,
          },
          requestOptions,
        ),
      create: (input: PermissionsCreateInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: PermissionsCreateOutput }>(
          {
            method: "POST",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/permission`,
            body: {
              id: input["id"],
              action: input["action"],
              resources: input["resources"],
              save: input["save"],
              metadata: input["metadata"],
              source: input["source"],
              agent: input["agent"],
            },
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      list: (input: PermissionsListInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: PermissionsListOutput }>(
          {
            method: "GET",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/permission`,
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      get: (input: PermissionsGetInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: PermissionsGetOutput }>(
          {
            method: "GET",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/permission/${encodeURIComponent(input.requestID)}`,
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      reply: (input: PermissionsReplyInput, requestOptions?: RequestOptions) =>
        request<PermissionsReplyOutput>(
          {
            method: "POST",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/permission/${encodeURIComponent(input.requestID)}/reply`,
            body: { reply: input["reply"], message: input["message"] },
            successStatus: 204,
            declaredStatuses: [404, 400, 401],
            empty: true,
          },
          requestOptions,
        ),
    },
    files: {
      list: (input?: FilesListInput, requestOptions?: RequestOptions) =>
        request<FilesListOutput>(
          {
            method: "GET",
            path: `/api/fs/list`,
            query: { location: input?.["location"], path: input?.["path"] },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ),
      find: (input: FilesFindInput, requestOptions?: RequestOptions) =>
        request<FilesFindOutput>(
          {
            method: "GET",
            path: `/api/fs/find`,
            query: { location: input["location"], query: input["query"], type: input["type"], limit: input["limit"] },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ),
    },
    commands: {
      list: (input?: CommandsListInput, requestOptions?: RequestOptions) =>
        request<CommandsListOutput>(
          {
            method: "GET",
            path: `/api/command`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ),
    },
    skills: {
      list: (input?: SkillsListInput, requestOptions?: RequestOptions) =>
        request<SkillsListOutput>(
          {
            method: "GET",
            path: `/api/skill`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ),
    },
    events: {
      subscribe: (requestOptions?: RequestOptions): AsyncIterable<EventsSubscribeOutput> =>
        sse<EventsSubscribeOutput>(
          { method: "GET", path: `/api/event`, successStatus: 200, declaredStatuses: [401, 400], empty: false },
          requestOptions,
        ),
    },
    ptys: {
      list: (input?: PtysListInput, requestOptions?: RequestOptions) =>
        request<PtysListOutput>(
          {
            method: "GET",
            path: `/api/pty`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ),
      create: (input?: PtysCreateInput, requestOptions?: RequestOptions) =>
        request<PtysCreateOutput>(
          {
            method: "POST",
            path: `/api/pty`,
            query: { location: input?.["location"] },
            body: {
              command: input?.["command"],
              args: input?.["args"],
              cwd: input?.["cwd"],
              title: input?.["title"],
              env: input?.["env"],
            },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ),
      get: (input: PtysGetInput, requestOptions?: RequestOptions) =>
        request<PtysGetOutput>(
          {
            method: "GET",
            path: `/api/pty/${encodeURIComponent(input.ptyID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      update: (input: PtysUpdateInput, requestOptions?: RequestOptions) =>
        request<PtysUpdateOutput>(
          {
            method: "PUT",
            path: `/api/pty/${encodeURIComponent(input.ptyID)}`,
            query: { location: input["location"] },
            body: { title: input["title"], size: input["size"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      remove: (input: PtysRemoveInput, requestOptions?: RequestOptions) =>
        request<PtysRemoveOutput>(
          {
            method: "DELETE",
            path: `/api/pty/${encodeURIComponent(input.ptyID)}`,
            query: { location: input["location"] },
            successStatus: 204,
            declaredStatuses: [404, 401, 400],
            empty: true,
          },
          requestOptions,
        ),
    },
    questions: {
      listRequests: (input?: QuestionsListRequestsInput, requestOptions?: RequestOptions) =>
        request<QuestionsListRequestsOutput>(
          {
            method: "GET",
            path: `/api/question/request`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ),
      list: (input: QuestionsListInput, requestOptions?: RequestOptions) =>
        request<{ readonly data: QuestionsListOutput }>(
          {
            method: "GET",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/question`,
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ).then((value) => value.data),
      reply: (input: QuestionsReplyInput, requestOptions?: RequestOptions) =>
        request<QuestionsReplyOutput>(
          {
            method: "POST",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/question/${encodeURIComponent(input.requestID)}/reply`,
            body: { answers: input["answers"] },
            successStatus: 204,
            declaredStatuses: [404, 400, 401],
            empty: true,
          },
          requestOptions,
        ),
      reject: (input: QuestionsRejectInput, requestOptions?: RequestOptions) =>
        request<QuestionsRejectOutput>(
          {
            method: "POST",
            path: `/api/session/${encodeURIComponent(input.sessionID)}/question/${encodeURIComponent(input.requestID)}/reject`,
            successStatus: 204,
            declaredStatuses: [404, 400, 401],
            empty: true,
          },
          requestOptions,
        ),
    },
    references: {
      list: (input?: ReferencesListInput, requestOptions?: RequestOptions) =>
        request<ReferencesListOutput>(
          {
            method: "GET",
            path: `/api/reference`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ),
    },
    projectCopies: {
      create: (input: ProjectCopiesCreateInput, requestOptions?: RequestOptions) =>
        request<ProjectCopiesCreateOutput>(
          {
            method: "POST",
            path: `/experimental/project/${encodeURIComponent(input.projectID)}/copy`,
            query: { location: input["location"] },
            body: { strategy: input["strategy"], directory: input["directory"], name: input["name"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      remove: (input: ProjectCopiesRemoveInput, requestOptions?: RequestOptions) =>
        request<ProjectCopiesRemoveOutput>(
          {
            method: "DELETE",
            path: `/experimental/project/${encodeURIComponent(input.projectID)}/copy`,
            query: { location: input["location"] },
            body: { directory: input["directory"], force: input["force"] },
            successStatus: 204,
            declaredStatuses: [400, 401],
            empty: true,
          },
          requestOptions,
        ),
      refresh: (input: ProjectCopiesRefreshInput, requestOptions?: RequestOptions) =>
        request<ProjectCopiesRefreshOutput>(
          {
            method: "POST",
            path: `/experimental/project/${encodeURIComponent(input.projectID)}/copy/refresh`,
            query: { location: input["location"] },
            successStatus: 204,
            declaredStatuses: [400, 401],
            empty: true,
          },
          requestOptions,
        ),
    },
    "server.novel": {
      list: (input?: ServerNovelListInput, requestOptions?: RequestOptions) =>
        request<ServerNovelListOutput>(
          {
            method: "GET",
            path: `/api/novel`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      "pending-summary": (input?: ServerNovelPendingSummaryInput, requestOptions?: RequestOptions) =>
        request<ServerNovelPendingSummaryOutput>(
          {
            method: "GET",
            path: `/api/novel/pending-summary`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      create: (input: ServerNovelCreateInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateOutput>(
          {
            method: "POST",
            path: `/api/novel`,
            query: { location: input["location"] },
            body: {
              title: input["title"],
              genre: input["genre"],
              synopsis: input["synopsis"],
              contentNature: input["contentNature"],
            },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      "for-session": (input: ServerNovelForSessionInput, requestOptions?: RequestOptions) =>
        request<ServerNovelForSessionOutput>(
          {
            method: "GET",
            path: `/api/novel/for-session/${encodeURIComponent(input.sessionID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "session-bindings": (input?: ServerNovelSessionBindingsInput, requestOptions?: RequestOptions) =>
        request<ServerNovelSessionBindingsOutput>(
          {
            method: "GET",
            path: `/api/novel/session-bindings`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      "writing-batch": (input: ServerNovelWritingBatchInput, requestOptions?: RequestOptions) =>
        request<ServerNovelWritingBatchOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/writing-batch`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "writing-batch-cancel": (input: ServerNovelWritingBatchCancelInput, requestOptions?: RequestOptions) =>
        request<ServerNovelWritingBatchCancelOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/writing-batch/cancel`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      detail: (input: ServerNovelDetailInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDetailOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      volumes: (input: ServerNovelVolumesInput, requestOptions?: RequestOptions) =>
        request<ServerNovelVolumesOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/volumes`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      chapters: (input: ServerNovelChaptersInput, requestOptions?: RequestOptions) =>
        request<ServerNovelChaptersOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/chapters`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      chapter: (input: ServerNovelChapterInput, requestOptions?: RequestOptions) =>
        request<ServerNovelChapterOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/chapters/${encodeURIComponent(input.chapterID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "chapter-versions": (input: ServerNovelChapterVersionsInput, requestOptions?: RequestOptions) =>
        request<ServerNovelChapterVersionsOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/chapters/${encodeURIComponent(input.chapterID)}/versions`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "chapter-reviews": (input: ServerNovelChapterReviewsInput, requestOptions?: RequestOptions) =>
        request<ServerNovelChapterReviewsOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/chapters/${encodeURIComponent(input.chapterID)}/reviews`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      rollback: (input: ServerNovelRollbackInput, requestOptions?: RequestOptions) =>
        request<ServerNovelRollbackOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/chapters/${encodeURIComponent(input.chapterID)}/rollback`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "update-content": (input: ServerNovelUpdateContentInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateContentOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/chapters/${encodeURIComponent(input.chapterID)}/content`,
            query: { location: input["location"] },
            body: { content: input["content"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      approval: (input: ServerNovelApprovalInput, requestOptions?: RequestOptions) =>
        request<ServerNovelApprovalOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/chapters/${encodeURIComponent(input.chapterID)}/approval`,
            query: { location: input["location"] },
            body: { action: input["action"], comment: input["comment"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      characters: (input: ServerNovelCharactersInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCharactersOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/characters`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "plot-threads": (input: ServerNovelPlotThreadsInput, requestOptions?: RequestOptions) =>
        request<ServerNovelPlotThreadsOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/plot-threads`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      foreshadowing: (input: ServerNovelForeshadowingInput, requestOptions?: RequestOptions) =>
        request<ServerNovelForeshadowingOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/foreshadowing`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "world-entries": (input: ServerNovelWorldEntriesInput, requestOptions?: RequestOptions) =>
        request<ServerNovelWorldEntriesOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/world-entries`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      outline: (input: ServerNovelOutlineInput, requestOptions?: RequestOptions) =>
        request<ServerNovelOutlineOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/outline`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "update-outline": (input: ServerNovelUpdateOutlineInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateOutlineOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/outline`,
            query: { location: input["location"] },
            body: { section: input["section"], id: input["id"], markdown: input["markdown"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      export: (input: ServerNovelExportInput, requestOptions?: RequestOptions) =>
        request<ServerNovelExportOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/export`,
            query: { format: input["format"], location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "delete-chapter": (input: ServerNovelDeleteChapterInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDeleteChapterOutput>(
          {
            method: "DELETE",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/chapters/${encodeURIComponent(input.chapterID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "create-volume": (input: ServerNovelCreateVolumeInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateVolumeOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/volumes`,
            query: { location: input["location"] },
            body: { title: input["title"], summary: input["summary"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "update-volume": (input: ServerNovelUpdateVolumeInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateVolumeOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/volumes/${encodeURIComponent(input.volumeID)}`,
            query: { location: input["location"] },
            body: { title: input["title"], summary: input["summary"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "delete-volume": (input: ServerNovelDeleteVolumeInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDeleteVolumeOutput>(
          {
            method: "DELETE",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/volumes/${encodeURIComponent(input.volumeID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "restore-version": (input: ServerNovelRestoreVersionInput, requestOptions?: RequestOptions) =>
        request<ServerNovelRestoreVersionOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/chapters/${encodeURIComponent(input.chapterID)}/restore`,
            query: { location: input["location"] },
            body: { version: input["version"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "move-chapter": (input: ServerNovelMoveChapterInput, requestOptions?: RequestOptions) =>
        request<ServerNovelMoveChapterOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/chapters/${encodeURIComponent(input.chapterID)}/move`,
            query: { location: input["location"] },
            body: { action: input["action"], volumeId: input["volumeId"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "update-chapter": (input: ServerNovelUpdateChapterInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateChapterOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/chapters/${encodeURIComponent(input.chapterID)}`,
            query: { location: input["location"] },
            body: { title: input["title"], status: input["status"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      relationships: (input: ServerNovelRelationshipsInput, requestOptions?: RequestOptions) =>
        request<ServerNovelRelationshipsOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/relationships`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "create-relationship": (input: ServerNovelCreateRelationshipInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateRelationshipOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/relationships`,
            query: { location: input["location"] },
            body: {
              charAId: input["charAId"],
              charBId: input["charBId"],
              type: input["type"],
              description: input["description"],
            },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "update-relationship": (input: ServerNovelUpdateRelationshipInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateRelationshipOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/relationships/${encodeURIComponent(input.relationshipID)}`,
            query: { location: input["location"] },
            body: { type: input["type"], description: input["description"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "delete-relationship": (input: ServerNovelDeleteRelationshipInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDeleteRelationshipOutput>(
          {
            method: "DELETE",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/relationships/${encodeURIComponent(input.relationshipID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "character-states": (input: ServerNovelCharacterStatesInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCharacterStatesOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/characters/${encodeURIComponent(input.characterID)}/states`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "all-character-states": (input: ServerNovelAllCharacterStatesInput, requestOptions?: RequestOptions) =>
        request<ServerNovelAllCharacterStatesOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/character-states`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "create-character-state": (input: ServerNovelCreateCharacterStateInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateCharacterStateOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/characters/${encodeURIComponent(input.characterID)}/states`,
            query: { location: input["location"] },
            body: {
              chapterId: input["chapterId"],
              place: input["place"],
              mood: input["mood"],
              summary: input["summary"],
            },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "update-character-state": (input: ServerNovelUpdateCharacterStateInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateCharacterStateOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/character-states/${encodeURIComponent(input.stateID)}`,
            query: { location: input["location"] },
            body: { active: input["active"], place: input["place"], mood: input["mood"], summary: input["summary"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "delete-character-state": (input: ServerNovelDeleteCharacterStateInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDeleteCharacterStateOutput>(
          {
            method: "DELETE",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/character-states/${encodeURIComponent(input.stateID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "style-guide": (input: ServerNovelStyleGuideInput, requestOptions?: RequestOptions) =>
        request<ServerNovelStyleGuideOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/style-guide`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "update-style-guide": (input: ServerNovelUpdateStyleGuideInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateStyleGuideOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/style-guide`,
            query: { location: input["location"] },
            body: { tone: input["tone"], pov: input["pov"], tense: input["tense"], rules: input["rules"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      soul: (input: ServerNovelSoulInput, requestOptions?: RequestOptions) =>
        request<ServerNovelSoulOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/soul`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "update-soul": (input: ServerNovelUpdateSoulInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateSoulOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/soul`,
            query: { location: input["location"] },
            body: { content: input["content"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      search: (input: ServerNovelSearchInput, requestOptions?: RequestOptions) =>
        request<ServerNovelSearchOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/search`,
            query: { q: input["q"], location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      tension: (input: ServerNovelTensionInput, requestOptions?: RequestOptions) =>
        request<ServerNovelTensionOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/tension`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "ai-artifacts": (input: ServerNovelAiArtifactsInput, requestOptions?: RequestOptions) =>
        request<ServerNovelAiArtifactsOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/ai-artifacts`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      bind: (input: ServerNovelBindInput, requestOptions?: RequestOptions) =>
        request<ServerNovelBindOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/bind`,
            query: { location: input["location"] },
            body: { sessionID: input["sessionID"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "create-chapter": (input: ServerNovelCreateChapterInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateChapterOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/chapters`,
            query: { location: input["location"] },
            body: { title: input["title"], volumeId: input["volumeId"], order: input["order"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      update: (input: ServerNovelUpdateInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}`,
            query: { location: input["location"] },
            body: {
              title: input["title"],
              synopsis: input["synopsis"],
              genre: input["genre"],
              contentNature: input["contentNature"],
            },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      delete: (input: ServerNovelDeleteInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDeleteOutput>(
          {
            method: "DELETE",
            path: `/api/novel/${encodeURIComponent(input.novelID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "create-character": (input: ServerNovelCreateCharacterInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateCharacterOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/characters`,
            query: { location: input["location"] },
            body: {
              name: input["name"],
              role: input["role"],
              description: input["description"],
              profile: input["profile"],
            },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "update-character": (input: ServerNovelUpdateCharacterInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateCharacterOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/characters/${encodeURIComponent(input.characterID)}`,
            query: { location: input["location"] },
            body: {
              name: input["name"],
              role: input["role"],
              description: input["description"],
              status: input["status"],
              profile: input["profile"],
            },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "delete-character": (input: ServerNovelDeleteCharacterInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDeleteCharacterOutput>(
          {
            method: "DELETE",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/characters/${encodeURIComponent(input.characterID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "create-tension": (input: ServerNovelCreateTensionInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateTensionOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/tension`,
            query: { location: input["location"] },
            body: { chapterNumber: input["chapterNumber"], level: input["level"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "update-tension": (input: ServerNovelUpdateTensionInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateTensionOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/tension/${encodeURIComponent(input.pointID)}`,
            query: { location: input["location"] },
            body: { level: input["level"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "delete-tension": (input: ServerNovelDeleteTensionInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDeleteTensionOutput>(
          {
            method: "DELETE",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/tension/${encodeURIComponent(input.pointID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "create-plot-thread": (input: ServerNovelCreatePlotThreadInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreatePlotThreadOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/plot-threads`,
            query: { location: input["location"] },
            body: { title: input["title"], priority: input["priority"], description: input["description"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "update-plot-thread": (input: ServerNovelUpdatePlotThreadInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdatePlotThreadOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/plot-threads/${encodeURIComponent(input.threadID)}`,
            query: { location: input["location"] },
            body: {
              title: input["title"],
              status: input["status"],
              priority: input["priority"],
              description: input["description"],
            },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "delete-plot-thread": (input: ServerNovelDeletePlotThreadInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDeletePlotThreadOutput>(
          {
            method: "DELETE",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/plot-threads/${encodeURIComponent(input.threadID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "create-foreshadowing": (input: ServerNovelCreateForeshadowingInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateForeshadowingOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/foreshadowing`,
            query: { location: input["location"] },
            body: { content: input["content"], plantedChapterId: input["plantedChapterId"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "update-foreshadowing": (input: ServerNovelUpdateForeshadowingInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateForeshadowingOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/foreshadowing/${encodeURIComponent(input.entryID)}`,
            query: { location: input["location"] },
            body: { content: input["content"], state: input["state"], resolvedChapterId: input["resolvedChapterId"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "delete-foreshadowing": (input: ServerNovelDeleteForeshadowingInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDeleteForeshadowingOutput>(
          {
            method: "DELETE",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/foreshadowing/${encodeURIComponent(input.entryID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "create-world-entry": (input: ServerNovelCreateWorldEntryInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateWorldEntryOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/world-entries`,
            query: { location: input["location"] },
            body: { category: input["category"], title: input["title"], content: input["content"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "update-world-entry": (input: ServerNovelUpdateWorldEntryInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateWorldEntryOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/world-entries/${encodeURIComponent(input.entryID)}`,
            query: { location: input["location"] },
            body: { category: input["category"], title: input["title"], content: input["content"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "delete-world-entry": (input: ServerNovelDeleteWorldEntryInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDeleteWorldEntryOutput>(
          {
            method: "DELETE",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/world-entries/${encodeURIComponent(input.entryID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      structure: (input: ServerNovelStructureInput, requestOptions?: RequestOptions) =>
        request<ServerNovelStructureOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/structure`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      arcs: (input: ServerNovelArcsInput, requestOptions?: RequestOptions) =>
        request<ServerNovelArcsOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/arcs`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "create-arc": (input: ServerNovelCreateArcInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateArcOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/arcs`,
            query: { location: input["location"] },
            body: {
              arcType: input["arcType"],
              title: input["title"],
              summary: input["summary"],
              status: input["status"],
              targetCharacterId: input["targetCharacterId"],
              plannedStartChapter: input["plannedStartChapter"],
              plannedEndChapter: input["plannedEndChapter"],
            },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "update-arc": (input: ServerNovelUpdateArcInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateArcOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/arcs/${encodeURIComponent(input.arcID)}`,
            query: { location: input["location"] },
            body: {
              title: input["title"],
              summary: input["summary"],
              status: input["status"],
              arcType: input["arcType"],
              targetCharacterId: input["targetCharacterId"],
              plannedStartChapter: input["plannedStartChapter"],
              plannedEndChapter: input["plannedEndChapter"],
              actualStartChapter: input["actualStartChapter"],
              actualEndChapter: input["actualEndChapter"],
            },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "delete-arc": (input: ServerNovelDeleteArcInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDeleteArcOutput>(
          {
            method: "DELETE",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/arcs/${encodeURIComponent(input.arcID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "arc-beats": (input: ServerNovelArcBeatsInput, requestOptions?: RequestOptions) =>
        request<ServerNovelArcBeatsOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/arcs/${encodeURIComponent(input.arcID)}/beats`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "create-beat": (input: ServerNovelCreateBeatInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateBeatOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/beats`,
            query: { location: input["location"] },
            body: {
              arcId: input["arcId"],
              chapterId: input["chapterId"],
              chapterOrder: input["chapterOrder"],
              label: input["label"],
              kind: input["kind"],
              summary: input["summary"],
            },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "update-beat": (input: ServerNovelUpdateBeatInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateBeatOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/beats/${encodeURIComponent(input.beatID)}`,
            query: { location: input["location"] },
            body: {
              label: input["label"],
              kind: input["kind"],
              summary: input["summary"],
              status: input["status"],
              chapterId: input["chapterId"],
              chapterOrder: input["chapterOrder"],
            },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "delete-beat": (input: ServerNovelDeleteBeatInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDeleteBeatOutput>(
          {
            method: "DELETE",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/beats/${encodeURIComponent(input.beatID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "volume-reviews": (input: ServerNovelVolumeReviewsInput, requestOptions?: RequestOptions) =>
        request<ServerNovelVolumeReviewsOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/volumes/${encodeURIComponent(input.volumeID)}/reviews`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "create-volume-review": (input: ServerNovelCreateVolumeReviewInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateVolumeReviewOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/volumes/${encodeURIComponent(input.volumeID)}/reviews`,
            query: { location: input["location"] },
            body: {
              overall: input["overall"],
              score: input["score"],
              strengths: input["strengths"],
              weaknesses: input["weaknesses"],
              structure: input["structure"],
              characterArcs: input["characterArcs"],
              openThreads: input["openThreads"],
              recommendations: input["recommendations"],
            },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "editorial-reports": (input: ServerNovelEditorialReportsInput, requestOptions?: RequestOptions) =>
        request<ServerNovelEditorialReportsOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/editorial-reports`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "create-editorial-report": (input: ServerNovelCreateEditorialReportInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateEditorialReportOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/editorial-reports`,
            query: { location: input["location"] },
            body: {
              scopeType: input["scopeType"],
              scopeId: input["scopeId"],
              summary: input["summary"],
              risks: input["risks"],
              recommendations: input["recommendations"],
            },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      annotations: (input: ServerNovelAnnotationsInput, requestOptions?: RequestOptions) =>
        request<ServerNovelAnnotationsOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/annotations`,
            query: { location: input["location"], targetType: input["targetType"], targetId: input["targetId"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "create-annotation": (input: ServerNovelCreateAnnotationInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateAnnotationOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/annotations`,
            query: { location: input["location"] },
            body: {
              targetType: input["targetType"],
              targetId: input["targetId"],
              field: input["field"],
              parentId: input["parentId"],
              authorSessionId: input["authorSessionId"],
              source: input["source"],
              anchorType: input["anchorType"],
              paragraphIndex: input["paragraphIndex"],
              startOffset: input["startOffset"],
              endOffset: input["endOffset"],
              endParagraphIndex: input["endParagraphIndex"],
              quote: input["quote"],
              comment: input["comment"],
              suggestedReplacement: input["suggestedReplacement"],
            },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "update-annotation": (input: ServerNovelUpdateAnnotationInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateAnnotationOutput>(
          {
            method: "PATCH",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/annotations/${encodeURIComponent(input.annotationID)}`,
            query: { location: input["location"] },
            body: {
              comment: input["comment"],
              status: input["status"],
              suggestedReplacement: input["suggestedReplacement"],
              quote: input["quote"],
              executionRoundId: input["executionRoundId"],
            },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "delete-annotation": (input: ServerNovelDeleteAnnotationInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDeleteAnnotationOutput>(
          {
            method: "DELETE",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/annotations/${encodeURIComponent(input.annotationID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "create-annotation-round": (input: ServerNovelCreateAnnotationRoundInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateAnnotationRoundOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/annotation-rounds`,
            query: { location: input["location"] },
            body: {
              targetType: input["targetType"],
              targetId: input["targetId"],
              promptSnapshot: input["promptSnapshot"],
              status: input["status"],
              annotationsSnapshot: input["annotationsSnapshot"],
              resultSummary: input["resultSummary"],
            },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "annotation-rounds": (input: ServerNovelAnnotationRoundsInput, requestOptions?: RequestOptions) =>
        request<ServerNovelAnnotationRoundsOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/annotation-rounds`,
            query: { location: input["location"], targetType: input["targetType"], targetId: input["targetId"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "update-annotation-round": (input: ServerNovelUpdateAnnotationRoundInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateAnnotationRoundOutput>(
          {
            method: "PATCH",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/annotation-rounds/${encodeURIComponent(input.roundID)}`,
            query: { location: input["location"] },
            body: {
              status: input["status"],
              resultSummary: input["resultSummary"],
              resultRefId: input["resultRefId"],
              promptSnapshot: input["promptSnapshot"],
            },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      analyze: (input: ServerNovelAnalyzeInput, requestOptions?: RequestOptions) =>
        request<ServerNovelAnalyzeOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/settings-organization/analyze`,
            query: { location: input["location"] },
            body: { scope: input["scope"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "dry-run": (input: ServerNovelDryRunInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDryRunOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/settings-organization/dry-run`,
            query: { location: input["location"] },
            body: { planJson: input["planJson"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      apply: (input: ServerNovelApplyInput, requestOptions?: RequestOptions) =>
        request<ServerNovelApplyOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/settings-organization/apply`,
            query: { location: input["location"] },
            body: { planJson: input["planJson"], planDigest: input["planDigest"], confirmed: input["confirmed"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      analyzeImport: (input: ServerNovelAnalyzeImportInput, requestOptions?: RequestOptions) =>
        request<ServerNovelAnalyzeImportOutput>(
          {
            method: "POST",
            path: `/api/novel/import/analyze`,
            query: { location: input["location"] },
            body: {
              dataUrl: input["dataUrl"],
              filename: input["filename"],
              cleanEnabled: input["cleanEnabled"],
              encoding: input["encoding"],
              fallbackFixedLength: input["fallbackFixedLength"],
              splitRange: input["splitRange"],
              splitMode: input["splitMode"],
              forceSplitRange: input["forceSplitRange"],
            },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      applyImport: (input: ServerNovelApplyImportInput, requestOptions?: RequestOptions) =>
        request<ServerNovelApplyImportOutput>(
          {
            method: "POST",
            path: `/api/novel/import/apply`,
            query: { location: input["location"] },
            body: {
              previewToken: input["previewToken"],
              title: input["title"],
              dataUrl: input["dataUrl"],
              filename: input["filename"],
              cleanEnabled: input["cleanEnabled"],
              encoding: input["encoding"],
              fallbackFixedLength: input["fallbackFixedLength"],
              splitRange: input["splitRange"],
              splitMode: input["splitMode"],
              forceSplitRange: input["forceSplitRange"],
            },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      items: (input: ServerNovelItemsInput, requestOptions?: RequestOptions) =>
        request<ServerNovelItemsOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/review-inbox`,
            query: {
              location: input["location"],
              source: input["source"],
              limit: input["limit"],
              offset: input["offset"],
              showProcessed: input["showProcessed"],
            },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      counts: (input: ServerNovelCountsInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCountsOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/review-inbox/counts`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "candidate-accept": (input: ServerNovelCandidateAcceptInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCandidateAcceptOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/review-inbox/candidates/${encodeURIComponent(input.candidateID)}/accept`,
            query: { location: input["location"] },
            body: { allowNewCategory: input["allowNewCategory"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "candidate-reject": (input: ServerNovelCandidateRejectInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCandidateRejectOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/review-inbox/candidates/${encodeURIComponent(input.candidateID)}/reject`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "candidate-merge": (input: ServerNovelCandidateMergeInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCandidateMergeOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/review-inbox/candidates/merge`,
            query: { location: input["location"] },
            body: {
              pendingIds: input["pendingIds"],
              newId: input["newId"],
              allowNewCategory: input["allowNewCategory"],
            },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "proposal-list": (input: ServerNovelProposalListInput, requestOptions?: RequestOptions) =>
        request<ServerNovelProposalListOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/cleanup-proposals`,
            query: { location: input["location"], status: input["status"], chapterID: input["chapterID"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "proposal-counts": (input: ServerNovelProposalCountsInput, requestOptions?: RequestOptions) =>
        request<ServerNovelProposalCountsOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/cleanup-proposals/counts`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "proposal-accept": (input: ServerNovelProposalAcceptInput, requestOptions?: RequestOptions) =>
        request<ServerNovelProposalAcceptOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/cleanup-proposals/${encodeURIComponent(input.proposalID)}/accept`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "proposal-accept-batch": (input: ServerNovelProposalAcceptBatchInput, requestOptions?: RequestOptions) =>
        request<ServerNovelProposalAcceptBatchOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/cleanup-proposals/accept-batch`,
            query: { location: input["location"] },
            body: { proposalIds: input["proposalIds"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "proposal-reject": (input: ServerNovelProposalRejectInput, requestOptions?: RequestOptions) =>
        request<ServerNovelProposalRejectOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/cleanup-proposals/${encodeURIComponent(input.proposalID)}/reject`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "proposal-revert": (input: ServerNovelProposalRevertInput, requestOptions?: RequestOptions) =>
        request<ServerNovelProposalRevertOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/cleanup-proposals/${encodeURIComponent(input.proposalID)}/revert`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "conflict-resolve": (input: ServerNovelConflictResolveInput, requestOptions?: RequestOptions) =>
        request<ServerNovelConflictResolveOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/review-inbox/conflicts/${encodeURIComponent(input.conflictID)}/resolve`,
            query: { location: input["location"] },
            body: { action: input["action"], content: input["content"], note: input["note"], source: input["source"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "staged-accept": (input: ServerNovelStagedAcceptInput, requestOptions?: RequestOptions) =>
        request<ServerNovelStagedAcceptOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/review-inbox/staged/${encodeURIComponent(input.stagedID)}/accept`,
            query: { location: input["location"] },
            body: { after: input["after"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "staged-reject": (input: ServerNovelStagedRejectInput, requestOptions?: RequestOptions) =>
        request<ServerNovelStagedRejectOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/review-inbox/staged/${encodeURIComponent(input.stagedID)}/reject`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      batch: (input: ServerNovelBatchInput, requestOptions?: RequestOptions) =>
        request<ServerNovelBatchOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/review-inbox/batch`,
            query: { location: input["location"] },
            body: { planJson: input["planJson"], source: input["source"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "fact-list": (input: ServerNovelFactListInput, requestOptions?: RequestOptions) =>
        request<ServerNovelFactListOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/memory-facts`,
            query: {
              location: input["location"],
              status: input["status"],
              factType: input["factType"],
              chapterId: input["chapterId"],
              q: input["q"],
              limit: input["limit"],
              offset: input["offset"],
            },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "fact-counts": (input: ServerNovelFactCountsInput, requestOptions?: RequestOptions) =>
        request<ServerNovelFactCountsOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/memory-facts/counts`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "memory-maintenance": (input: ServerNovelMemoryMaintenanceInput, requestOptions?: RequestOptions) =>
        request<ServerNovelMemoryMaintenanceOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/memory-maintenance`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "fact-create": (input: ServerNovelFactCreateInput, requestOptions?: RequestOptions) =>
        request<ServerNovelFactCreateOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/memory-facts`,
            query: { location: input["location"] },
            body: {
              text: input["text"],
              factType: input["factType"],
              entityHint: input["entityHint"],
              quote: input["quote"],
              chapterId: input["chapterId"],
            },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "fact-edit": (input: ServerNovelFactEditInput, requestOptions?: RequestOptions) =>
        request<ServerNovelFactEditOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/memory-facts/${encodeURIComponent(input.factID)}/edit`,
            query: { location: input["location"] },
            body: { text: input["text"], entityHint: input["entityHint"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "fact-approve": (input: ServerNovelFactApproveInput, requestOptions?: RequestOptions) =>
        request<ServerNovelFactApproveOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/memory-facts/${encodeURIComponent(input.factID)}/approve`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "fact-retire": (input: ServerNovelFactRetireInput, requestOptions?: RequestOptions) =>
        request<ServerNovelFactRetireOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/memory-facts/${encodeURIComponent(input.factID)}/retire`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "fact-unmerge": (input: ServerNovelFactUnmergeInput, requestOptions?: RequestOptions) =>
        request<ServerNovelFactUnmergeOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/memory-facts/${encodeURIComponent(input.factID)}/unmerge`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 503, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "canvas-layout": (input: ServerNovelCanvasLayoutInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCanvasLayoutOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/canvas-layout`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "upsert-canvas-layout": (input: ServerNovelUpsertCanvasLayoutInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpsertCanvasLayoutOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/canvas-layout`,
            query: { location: input["location"] },
            body: { layout: input["layout"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "create-world-map": (input: ServerNovelCreateWorldMapInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateWorldMapOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/maps`,
            query: { location: input["location"] },
            body: { title: input["title"], description: input["description"], status: input["status"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      "active-world-map": (input: ServerNovelActiveWorldMapInput, requestOptions?: RequestOptions) =>
        request<ServerNovelActiveWorldMapOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/maps/active`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      "draft-world-map": (input: ServerNovelDraftWorldMapInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDraftWorldMapOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/maps/draft`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      "update-world-map": (input: ServerNovelUpdateWorldMapInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateWorldMapOutput>(
          {
            method: "PATCH",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/maps/${encodeURIComponent(input.mapID)}`,
            query: { location: input["location"] },
            body: { title: input["title"], description: input["description"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      "delete-world-map": (input: ServerNovelDeleteWorldMapInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDeleteWorldMapOutput>(
          {
            method: "DELETE",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/maps/${encodeURIComponent(input.mapID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      "promote-world-map": (input: ServerNovelPromoteWorldMapInput, requestOptions?: RequestOptions) =>
        request<ServerNovelPromoteWorldMapOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/maps/${encodeURIComponent(input.mapID)}/promote`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      "create-world-map-feature": (input: ServerNovelCreateWorldMapFeatureInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateWorldMapFeatureOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/maps/${encodeURIComponent(input.mapID)}/features`,
            query: { location: input["location"] },
            body: {
              kind: input["kind"],
              name: input["name"],
              description: input["description"],
              color: input["color"],
              worldEntryId: input["worldEntryId"],
              x: input["x"],
              y: input["y"],
              polygon: input["polygon"],
            },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      "update-world-map-feature": (input: ServerNovelUpdateWorldMapFeatureInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateWorldMapFeatureOutput>(
          {
            method: "PATCH",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/maps/${encodeURIComponent(input.mapID)}/features/${encodeURIComponent(input.featureID)}`,
            query: { location: input["location"] },
            body: {
              name: input["name"],
              description: input["description"],
              color: input["color"],
              worldEntryId: input["worldEntryId"],
              x: input["x"],
              y: input["y"],
              polygon: input["polygon"],
            },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      "delete-world-map-feature": (input: ServerNovelDeleteWorldMapFeatureInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDeleteWorldMapFeatureOutput>(
          {
            method: "DELETE",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/maps/${encodeURIComponent(input.mapID)}/features/${encodeURIComponent(input.featureID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      "create-character-map-pin": (input: ServerNovelCreateCharacterMapPinInput, requestOptions?: RequestOptions) =>
        request<ServerNovelCreateCharacterMapPinOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/maps/${encodeURIComponent(input.mapID)}/pins`,
            query: { location: input["location"] },
            body: { characterId: input["characterId"], featureId: input["featureId"], x: input["x"], y: input["y"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      "update-character-map-pin": (input: ServerNovelUpdateCharacterMapPinInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateCharacterMapPinOutput>(
          {
            method: "PATCH",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/maps/${encodeURIComponent(input.mapID)}/pins/${encodeURIComponent(input.pinID)}`,
            query: { location: input["location"] },
            body: { featureId: input["featureId"], x: input["x"], y: input["y"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      "delete-character-map-pin": (input: ServerNovelDeleteCharacterMapPinInput, requestOptions?: RequestOptions) =>
        request<ServerNovelDeleteCharacterMapPinOutput>(
          {
            method: "DELETE",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/maps/${encodeURIComponent(input.mapID)}/pins/${encodeURIComponent(input.pinID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      "save-book-meta": (input: ServerNovelSaveBookMetaInput, requestOptions?: RequestOptions) =>
        request<ServerNovelSaveBookMetaOutput>(
          {
            method: "PUT",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/book-meta`,
            query: { location: input["location"] },
            body: {
              title: input["title"],
              synopsis: input["synopsis"],
              genre: input["genre"],
              styleGuide: input["styleGuide"],
            },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "sync-status": (input: ServerNovelSyncStatusInput, requestOptions?: RequestOptions) =>
        request<ServerNovelSyncStatusOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/sync-status`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "sync-retry": (input: ServerNovelSyncRetryInput, requestOptions?: RequestOptions) =>
        request<ServerNovelSyncRetryOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/sync/retry`,
            query: { location: input["location"] },
            body: { entryIds: input["entryIds"], chapterIds: input["chapterIds"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "upgrade-status": (input: ServerNovelUpgradeStatusInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpgradeStatusOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/upgrade/status`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "upgrade-start": (input: ServerNovelUpgradeStartInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpgradeStartOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/upgrade/start`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "upgrade-progress": (input: ServerNovelUpgradeProgressInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpgradeProgressOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/upgrade/progress`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "upgrade-pause": (input: ServerNovelUpgradePauseInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpgradePauseOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/upgrade/pause`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "upgrade-resume": (input: ServerNovelUpgradeResumeInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpgradeResumeOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/upgrade/resume`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      "image-list": (input: ServerNovelImageListInput, requestOptions?: RequestOptions) =>
        request<ServerNovelImageListOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/setting-images`,
            query: { location: input["location"], ownerType: input["ownerType"], ownerId: input["ownerId"] },
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ),
      upload: (input: ServerNovelUploadInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUploadOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/setting-images`,
            query: { location: input["location"] },
            body: {
              ownerType: input["ownerType"],
              ownerId: input["ownerId"],
              filename: input["filename"],
              dataUrl: input["dataUrl"],
            },
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ),
      read: (input: ServerNovelReadInput, requestOptions?: RequestOptions) =>
        request<ServerNovelReadOutput>(
          {
            method: "GET",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/setting-images/${encodeURIComponent(input.imageID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ),
      "update-note": (input: ServerNovelUpdateNoteInput, requestOptions?: RequestOptions) =>
        request<ServerNovelUpdateNoteOutput>(
          {
            method: "PATCH",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/setting-images/${encodeURIComponent(input.imageID)}`,
            query: { location: input["location"] },
            body: { note: input["note"] },
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ),
      reorder: (input: ServerNovelReorderInput, requestOptions?: RequestOptions) =>
        request<ServerNovelReorderOutput>(
          {
            method: "POST",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/setting-images/reorder`,
            query: { location: input["location"] },
            body: { ownerType: input["ownerType"], ownerId: input["ownerId"], orderedIds: input["orderedIds"] },
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ),
      remove: (input: ServerNovelRemoveInput, requestOptions?: RequestOptions) =>
        request<ServerNovelRemoveOutput>(
          {
            method: "DELETE",
            path: `/api/novel/${encodeURIComponent(input.novelID)}/setting-images/${encodeURIComponent(input.imageID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ),
    },
    novelModes: {
      get: (input?: NovelModesGetInput, requestOptions?: RequestOptions) =>
        request<NovelModesGetOutput>(
          {
            method: "GET",
            path: `/api/novel/mode`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      set: (input?: NovelModesSetInput, requestOptions?: RequestOptions) =>
        request<NovelModesSetOutput>(
          {
            method: "PUT",
            path: `/api/novel/mode`,
            query: { location: input?.["location"] },
            body: { writing_mode: input?.["writing_mode"], setup_mode: input?.["setup_mode"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
    },
    "server.technique": {
      list: (input?: ServerTechniqueListInput, requestOptions?: RequestOptions) =>
        request<ServerTechniqueListOutput>(
          {
            method: "GET",
            path: `/api/techniques`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      create: (input: ServerTechniqueCreateInput, requestOptions?: RequestOptions) =>
        request<ServerTechniqueCreateOutput>(
          {
            method: "POST",
            path: `/api/techniques`,
            query: { location: input["location"] },
            body: {
              name: input["name"],
              instruction: input["instruction"],
              principle: input["principle"],
              sceneTypes: input["sceneTypes"],
              level: input["level"],
              evidence: input["evidence"],
              commonMisuse: input["commonMisuse"],
              whenToUse: input["whenToUse"],
              problemTags: input["problemTags"],
              status: input["status"],
              scope: input["scope"],
            },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      config: (input?: ServerTechniqueConfigInput, requestOptions?: RequestOptions) =>
        request<ServerTechniqueConfigOutput>(
          {
            method: "GET",
            path: `/api/techniques/config`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      "set-config": (input: ServerTechniqueSetConfigInput, requestOptions?: RequestOptions) =>
        request<ServerTechniqueSetConfigOutput>(
          {
            method: "PUT",
            path: `/api/techniques/config`,
            query: { location: input["location"] },
            body: { enabled: input["enabled"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      rescope: (input?: ServerTechniqueRescopeInput, requestOptions?: RequestOptions) =>
        request<ServerTechniqueRescopeOutput>(
          {
            method: "POST",
            path: `/api/techniques/rescope`,
            query: { location: input?.["location"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      detail: (input: ServerTechniqueDetailInput, requestOptions?: RequestOptions) =>
        request<ServerTechniqueDetailOutput>(
          {
            method: "GET",
            path: `/api/techniques/${encodeURIComponent(input.techniqueID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
      update: (input: ServerTechniqueUpdateInput, requestOptions?: RequestOptions) =>
        request<ServerTechniqueUpdateOutput>(
          {
            method: "PUT",
            path: `/api/techniques/${encodeURIComponent(input.techniqueID)}`,
            query: { location: input["location"] },
            body: {
              name: input["name"],
              principle: input["principle"],
              instruction: input["instruction"],
              sceneTypes: input["sceneTypes"],
              level: input["level"],
              evidence: input["evidence"],
              commonMisuse: input["commonMisuse"],
              whenToUse: input["whenToUse"],
              problemTags: input["problemTags"],
              status: input["status"],
              scope: input["scope"],
            },
            successStatus: 200,
            declaredStatuses: [404, 400, 401],
            empty: false,
          },
          requestOptions,
        ),
      delete: (input: ServerTechniqueDeleteInput, requestOptions?: RequestOptions) =>
        request<ServerTechniqueDeleteOutput>(
          {
            method: "DELETE",
            path: `/api/techniques/${encodeURIComponent(input.techniqueID)}`,
            query: { location: input["location"] },
            successStatus: 200,
            declaredStatuses: [404, 401, 400],
            empty: false,
          },
          requestOptions,
        ),
    },
    "server.sync": {
      status: (requestOptions?: RequestOptions) =>
        request<ServerSyncStatusOutput>(
          { method: "GET", path: `/api/sync/status`, successStatus: 200, declaredStatuses: [400, 401], empty: false },
          requestOptions,
        ),
      test: (input: ServerSyncTestInput, requestOptions?: RequestOptions) =>
        request<ServerSyncTestOutput>(
          {
            method: "POST",
            path: `/api/sync/connection/test`,
            body: {
              url: input["url"],
              username: input["username"],
              password: input["password"],
              remoteRoot: input["remoteRoot"],
            },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ),
      save: (input: ServerSyncSaveInput, requestOptions?: RequestOptions) =>
        request<ServerSyncSaveOutput>(
          {
            method: "PUT",
            path: `/api/sync/connection`,
            body: {
              url: input["url"],
              username: input["username"],
              password: input["password"],
              remoteRoot: input["remoteRoot"],
            },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      remove: (requestOptions?: RequestOptions) =>
        request<ServerSyncRemoveOutput>(
          {
            method: "DELETE",
            path: `/api/sync/connection`,
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      set: (input: ServerSyncSetInput, requestOptions?: RequestOptions) =>
        request<ServerSyncSetOutput>(
          {
            method: "PUT",
            path: `/api/sync/root`,
            body: { rootDir: input["rootDir"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
      run: (requestOptions?: RequestOptions) =>
        request<ServerSyncRunOutput>(
          { method: "POST", path: `/api/sync/run`, successStatus: 200, declaredStatuses: [400, 401], empty: false },
          requestOptions,
        ),
      resolve: (input: ServerSyncResolveInput, requestOptions?: RequestOptions) =>
        request<ServerSyncResolveOutput>(
          {
            method: "POST",
            path: `/api/sync/resolve`,
            body: { name: input["name"], action: input["action"], names: input["names"] },
            successStatus: 200,
            declaredStatuses: [400, 401],
            empty: false,
          },
          requestOptions,
        ),
    },
    "server.soul": {
      global: (requestOptions?: RequestOptions) =>
        request<ServerSoulGlobalOutput>(
          { method: "GET", path: `/api/soul/global`, successStatus: 200, declaredStatuses: [401, 400], empty: false },
          requestOptions,
        ),
      "update-global": (input: ServerSoulUpdateGlobalInput, requestOptions?: RequestOptions) =>
        request<ServerSoulUpdateGlobalOutput>(
          {
            method: "PUT",
            path: `/api/soul/global`,
            body: { content: input["content"] },
            successStatus: 200,
            declaredStatuses: [401, 400],
            empty: false,
          },
          requestOptions,
        ),
    },
  }
}

function appendQuery(params: URLSearchParams, key: string, value: unknown): void {
  if (value === undefined || value === null) return
  if (Array.isArray(value)) {
    for (const item of value) appendQuery(params, key, item)
    return
  }
  if (typeof value === "object") {
    for (const [child, item] of Object.entries(value)) appendQuery(params, `${key}[${child}]`, item)
    return
  }
  params.append(key, String(value))
}

async function json(response: Response): Promise<unknown> {
  if (!isContentType(response, "application/json") && !response.headers.get("content-type")?.includes("+json")) {
    try {
      await response.body?.cancel()
    } catch {}
    throw new ClientError("UnsupportedContentType")
  }
  let text: string
  try {
    text = await response.text()
  } catch (cause) {
    throw new ClientError("Transport", { cause })
  }
  if (text === "") throw new ClientError("MalformedResponse")
  try {
    return JSON.parse(text)
  } catch (cause) {
    throw new ClientError("MalformedResponse", { cause })
  }
}

function isContentType(response: Response, expected: string) {
  return response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() === expected
}
