/**
 * \file endpoints.ts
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

/** The path prefix under which the dev server answers in fixture mode. */
export const FIXTURE_PREFIX = "/__fixtures";

/** The path that turns a nonce and an audience into a test presentation. */
export const FIXTURE_PRESENTATION_PATH = `${FIXTURE_PREFIX}/presentation`;

/** The path prefix under which the dev server forwards to the in-process relay. */
export const FIXTURE_RELAY_PATH = `${FIXTURE_PREFIX}/relay`;

/**
 * The base address the page is given for the compiled circuit keys in fixture mode. Nothing is served there,
 * because fixture mode does not prove.
 */
export const FIXTURE_ZK_CONFIG_PATH = `${FIXTURE_PREFIX}/zk-config`;

/** The path prefix under which the dev server forwards to the in-process operators, followed by the index. */
export const FIXTURE_OPERATOR_PATH = `${FIXTURE_PREFIX}/operator`;
