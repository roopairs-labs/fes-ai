"use client";

import { useEffect, useRef, useState } from "react";
import { IconArchive, IconChevronDown } from "@tabler/icons-react";

import { SectionErrorFallback } from "@/components/errors/section-error-boundary";
import { filterModels, ModelFilterMenu } from "@/components/model-filter-menu";
import { ModelGlyph } from "@/components/model-glyph";
import { matchCount } from "@/components/search-status";
import { Disclosure } from "@/components/ui/disclosure";
import { useCachedList } from "@/lib/cached-list";
import { useCoarsePointer } from "@/lib/coarse-pointer";
import { useModelAccess } from "@/lib/model-access";
import { useComposerModels } from "@/lib/model-catalog";
import { useModelFavorites } from "@/lib/model-favorites";
import { searchModels } from "@/lib/model-search";
import type { ComposerModel } from "@/lib/models";
import { revealInPane } from "@/lib/reveal";
import { useFreeTier } from "@/lib/use-free-tier";
import { useKeySection } from "@/lib/use-key-section";
import { ToggleSwitch } from "../toggle-switch";
import { AiPlansCard } from "./ai-plans/ai-plans-card";
import { ApiKeysGroup } from "./api-keys-group";
import { ConnectionOrderCard } from "./connection-order/connection-order-card";
import { FreeModelNote } from "./free-model-note";
import { ModelKeyCard } from "./model-key-card";
import { RunOutCard } from "./run-out/run-out-card";
import {
  SettingsCard,
  SettingsHeader,
  SettingsRow,
  SettingsSearchRow,
} from "./settings-rows";
import { useKeepInView } from "./use-keep-in-view";

function capabilityBlurb(model: ComposerModel): string {
  const bits = [
    model.imageOutput ? "makes images" : null,
    model.vision ? "sees images" : null,
    model.files ? "reads files" : null,
    model.thinkingLevels.some((level) => level !== "none")
      ? "can think longer"
      : null,
  ].filter((bit): bit is string => bit !== null);

  const blurb = bits.join(" · ");
  return blurb.charAt(0).toUpperCase() + blurb.slice(1);
}

/* Settings > Models: the AI plans a person can connect, which models the
   chat's menu offers, then their own OpenRouter key under Advanced. Where keys
   for other providers are switched on, all the keys sit under the plans
   instead. */
export function ModelsSection() {
  const { isPaid } = useModelAccess();
  const freeTier = useFreeTier(isPaid);
  const {
    key,
    workspaceOff,
    providers: offered,
    failed,
    retry,
    open,
    goToKey,
    setOpen,
    openAtKey,
  } = useKeySection();
  /* Who had a row last time, so the page doesn't rearrange itself while the
     answer is on its way. */
  const providers = useCachedList("model-key-providers", offered);
  const grouped = providers !== null && providers.length > 1;
  const keyCard = useRef<HTMLDivElement>(null);
  const keyInput = useRef<HTMLInputElement>(null);
  /* Focusing a field on a phone throws the keyboard over the page, and most
     people have to go and get a key first. */
  const coarsePointer = useCoarsePointer();

  const keepInView = useKeepInView();

  const showKey = () => {
    /* A row has the rest of the page above it, which may still be arriving. */
    if (keyCard.current) (grouped ? keepInView : revealInPane)(keyCard.current);
    if (!coarsePointer) keyInput.current?.focus({ preventScroll: true });
  };

  /* Under Advanced this waits for the panel to open. A row is already there. */
  useEffect(() => {
    if (grouped && goToKey) showKey();
  }, [grouped, goToKey]);

  const openRouterKey = failed ? (
    <SectionErrorFallback
      label="Your OpenRouter key"
      variant="inline"
      onRetry={retry}
    />
  ) : (
    <div ref={keyCard}>
      <ModelKeyCard
        provider="openrouter"
        inputRef={keyInput}
        listed={grouped}
        folded={grouped && !open}
      />
    </div>
  );

  return (
    <>
      <SettingsHeader
        title="Models"
        description="Choose which models show in the chat's model menu. Search there to find the rest."
      />
      <FreeModelNote
        show={freeTier !== null && !failed}
        status={key?.status}
        hold={workspaceOff ? "workspace_off" : key?.paused ? "paused" : undefined}
        onGoToKey={open ? showKey : openAtKey}
      />
      <AiPlansCard />
      {grouped && (
        <ApiKeysGroup providers={providers} openRouter={openRouterKey} />
      )}
      <ConnectionOrderCard />
      <RunOutCard />
      <ModelList isPaid={isPaid} />
      {!grouped && (
        <div className="mt-4">
          <Disclosure
            title="Advanced"
            description={
              key
                ? `Your OpenRouter key, ending in ${key.last4}`
                : "Use your own OpenRouter key"
            }
            open={open}
            onOpenChange={setOpen}
            onOpened={goToKey ? showKey : undefined}
          >
            {openRouterKey}
          </Disclosure>
        </div>
      )}
    </>
  );
}

function ModelList({ isPaid }: { isPaid: boolean | null }) {
  const models = useComposerModels();
  const { favorites, toggleFavorite } = useModelFavorites();
  const [query, setQuery] = useState("");
  const [provider, setProvider] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [legacyOpen, setLegacyOpen] = useState(false);

  /* Same visibility rule as the picker: Free (key Fast) belongs to the
     free plan alone. */
  const visibleModels = models.filter(
    (model) => model.key !== "Fast" || isPaid === false,
  );

  /* Legacy models fold behind a count row here too — same shelf as the
     picker; a typed search finds them directly. */
  const needle = query.trim();
  const filtered = filterModels(visibleModels, provider, capabilities);
  const shownModels = needle
    ? searchModels(filtered, needle)
    : filtered.filter((model) => !model.legacy);
  const legacyModels = needle
    ? []
    : filtered.filter((model) => model.legacy);
  const noneFound = `No models match “${needle}”.`;

  const modelRow = (model: ComposerModel) => (
    <SettingsRow
      key={model.key}
      iconNode={<ModelGlyph model={model} size={18} />}
      title={model.fullName ?? model.name}
      description={capabilityBlurb(model)}
      control={
        <ToggleSwitch
          checked={favorites.has(model.key)}
          onCheckedChange={() => toggleFavorite(model.key)}
          aria-label={`Show ${model.name} in the model menu`}
        />
      }
    />
  );

  return (
    <SettingsCard>
      <SettingsSearchRow
        value={query}
        onChange={setQuery}
        placeholder="Search models…"
        found={
          needle &&
          (shownModels.length > 0
            ? matchCount(shownModels.length, "model", needle)
            : noneFound)
        }
        trailing={
          <ModelFilterMenu
            models={visibleModels}
            provider={provider}
            onProviderChange={setProvider}
            capabilities={capabilities}
            onCapabilitiesChange={setCapabilities}
          />
        }
      />
      {shownModels.map(modelRow)}
      {legacyModels.length > 0 && (
        <button
          type="button"
          aria-expanded={legacyOpen}
          onClick={() => setLegacyOpen((prev) => !prev)}
          className="flex h-11 w-full cursor-pointer items-center gap-2.5 px-4 text-sm text-muted-foreground transition-colors duration-100 hover:text-foreground"
        >
          <IconArchive size={16} className="shrink-0" />
          {legacyModels.length} older{" "}
          {legacyModels.length === 1 ? "model" : "models"}
          <IconChevronDown
            size={15}
            className={`ml-auto shrink-0 transition-[rotate] duration-150 ${
              legacyOpen ? "rotate-180" : ""
            }`}
          />
        </button>
      )}
      {legacyOpen && legacyModels.map(modelRow)}
      {shownModels.length === 0 && legacyModels.length === 0 && (
        <p className="p-4 text-sm text-muted-foreground">
          {needle ? noneFound : "No models match those filters."}
        </p>
      )}
    </SettingsCard>
  );
}
