import type { TablerIcon } from "@tabler/icons-react";
import {
  IconBarbell,
  IconBrain,
  IconCpu,
  IconFeather,
  IconPaperclip,
  IconSearch,
  IconSparkles,
} from "@tabler/icons-react";

import type { PlanId } from "@/lib/plan";

export type PricingPlanId = "free" | PlanId;

export type PlanFeature = {
  icon: TablerIcon;
  label: string;
};

export type PlanDefinition = {
  id: PricingPlanId;
  name: string;
  tagline: string;
  description: string;
  features: PlanFeature[];
};

export const PLAN_DEFINITIONS: readonly PlanDefinition[] = [
  {
    id: "free",
    name: "Free",
    tagline: "Kick the tires, no card required.",
    description: "A gentle way to see if FES AI fits.",
    features: [
      { icon: IconSparkles, label: "Free messages every day" },
      { icon: IconFeather, label: "The Free model" },
      { icon: IconPaperclip, label: "File uploads" },
    ],
  },
  {
    id: "mini",
    name: "Mini",
    tagline: "A daily-driver budget.",
    description: "More room for everyday questions and quick work.",
    features: [
      { icon: IconCpu, label: "Plenty for daily questions" },
      { icon: IconBarbell, label: "Every model, Heavy included" },
      { icon: IconBrain, label: "Thinking mode for hard problems" },
      { icon: IconPaperclip, label: "Larger file uploads" },
      { icon: IconSearch, label: "Live web search" },
    ],
  },
  {
    id: "turbo",
    name: "Turbo",
    tagline: "More room. Smarter answers.",
    description: "The sweet spot for people who use FES AI every day.",
    features: [
      { icon: IconCpu, label: "More weekly usage than Mini" },
      { icon: IconBarbell, label: "Every model, with room to lean on Heavy" },
      { icon: IconBrain, label: "Thinking mode for hard problems" },
      { icon: IconPaperclip, label: "Larger file uploads" },
      { icon: IconSearch, label: "Live web search" },
    ],
  },
  {
    id: "mega",
    name: "Mega",
    tagline: "The whole toolbox.",
    description: "Heavy-duty headroom for the truly curious.",
    features: [
      { icon: IconCpu, label: "More weekly usage than Turbo" },
      { icon: IconBarbell, label: "Every model, all week, no flinching" },
      { icon: IconBrain, label: "Thinking mode" },
      { icon: IconPaperclip, label: "Larger file uploads" },
      { icon: IconSearch, label: "Live web search" },
    ],
  },
] as const;
