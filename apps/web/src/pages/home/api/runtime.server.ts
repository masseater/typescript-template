import { runner } from "@r_masseater/masseater-utils/workers-tracing/effect";

import { featureFlagsLive } from "#/pages/home/config/feature-flags.server";

export const runRequest = runner(featureFlagsLive);
