/**
 * \file use-demo.ts
 *
 * \author angel.castillo
 *
 * Copyright 2026 Biglup Labs
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { useEffect, useMemo, useReducer } from "react";

import { DemoController } from "./controller.js";
import { type FlowState, INITIAL_STATE, reduceFlow } from "./flow.js";
import type { DemoServices } from "./services.js";

/** The page state and the controller that changes it. */
export interface Demo {
  /** What the page shows. */
  readonly state: FlowState;
  /** Runs the steps. */
  readonly controller: DemoController;
}

/**
 * Keeps the page state and a controller for it. An attestation kept from an earlier visit is restored when
 * the page opens, and waiting for the wallet app, or a restore still under way, stops when the page closes.
 *
 * @param services What the page needs from the outside world.
 * @returns The state and the controller.
 */
export function useDemo(services: DemoServices): Demo {
  const [state, dispatch] = useReducer(reduceFlow, INITIAL_STATE);
  const controller = useMemo(() => new DemoController(services, dispatch), [services]);

  useEffect(() => {
    void controller.restore();

    return () => {
      controller.cancel();
    };
  }, [controller]);

  return { state, controller };
}
