/**
 * \file App.tsx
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

import { type ComponentType, type ReactNode, useState } from "react";

import type { DemoController } from "./controller.js";
import type { DemoFailure } from "./errors.js";
import { currentStep, type FlowState, type StepName } from "./flow.js";
import { LANGUAGES, type Language, MESSAGES, type Messages } from "./i18n.js";
import { QrCode } from "./QrCode.js";
import type { DemoServices, PresentationRequest } from "./services.js";
import { useDemo } from "./use-demo.js";

/** Properties of a component that offers a test presentation in place of the wallet app. */
export interface FixtureControlsProps {
  /** The language of the page. */
  readonly language: Language;
  /**
   * Reads what the presentation has to carry.
   *
   * @returns The nonce and audience of the open session.
   */
  readonly request: () => Promise<PresentationRequest | undefined>;
  /**
   * Gives the presentation to the page.
   *
   * @param presentation The presentation JWT.
   */
  readonly onPresentation: (presentation: string) => void;
}

/** Properties of {@link App}. */
export interface AppProps {
  /** What the page needs from the outside world. */
  readonly services: DemoServices;
  /** The language to start in. Defaults to Traditional Chinese. */
  readonly initialLanguage?: Language;
  /** Offers a test presentation in place of the wallet app. Left out in production. */
  readonly fixtureControls?: ComponentType<FixtureControlsProps> | undefined;
}

/**
 * Shows a failure as a message the holder can read.
 *
 * @param messages The texts of the page.
 * @param failure What went wrong.
 * @returns The text.
 */
function failureText(messages: Messages, failure: DemoFailure): string {
  return messages.failures[failure];
}

/**
 * Formats a Unix time as a date.
 *
 * @param messages The texts of the page.
 * @param seconds The time in seconds since the Unix epoch.
 * @returns The date in the language of the page.
 */
function dateText(messages: Messages, seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString(messages.locale, { dateStyle: "long" });
}

/** Properties of {@link StepPanel}. */
interface StepPanelProps {
  /** The step the panel is for. */
  readonly step: StepName;
  /** The step the holder is on. */
  readonly active: StepName;
  /** The texts of the page. */
  readonly messages: Messages;
  /** The content under the explanation. */
  readonly children: ReactNode;
}

/**
 * One step of the page: heading, explanation and content.
 *
 * @param props The step and its content.
 * @returns The panel.
 */
function StepPanel({ step, active, messages, children }: StepPanelProps) {
  return (
    <section className={step === active ? "step active" : "step"} aria-current={step === active ? "step" : undefined}>
      <h2>{messages.steps[step]}</h2>
      <p className="help">{messages.stepHelp[step]}</p>
      {children}
    </section>
  );
}

/** Properties of the panels that show one part of the state. */
interface PartProps {
  /** The page state. */
  readonly state: FlowState;
  /** The texts of the page. */
  readonly messages: Messages;
  /** Runs the steps. */
  readonly controller: DemoController;
}

/**
 * The content of the wallet step.
 *
 * @param props The state, texts and controller.
 * @returns The content.
 */
function ConnectPart({ state, messages, controller }: PartProps) {
  const { wallet } = state;

  return (
    <>
      {wallet.status === "connected" ? (
        <p role="status">{messages.status.connected(wallet.name)}</p>
      ) : (
        <button type="button" disabled={wallet.status === "connecting"} onClick={() => void controller.connect()}>
          {wallet.status === "failed" ? messages.buttons.retry : messages.buttons.connect}
        </button>
      )}
      {wallet.status === "connecting" && <p role="status">{messages.status.connecting}</p>}
      {wallet.status === "failed" && <p role="alert">{failureText(messages, wallet.failure)}</p>}
    </>
  );
}

/** Properties of {@link VerifyPart}. */
interface VerifyPartProps extends PartProps {
  /** The language of the page. */
  readonly language: Language;
  /** Offers a test presentation in place of the wallet app. */
  readonly fixtureControls: ComponentType<FixtureControlsProps> | undefined;
}

/**
 * The content of the verification step.
 *
 * @param props The state, texts, controller and optional test presentation controls.
 * @returns The content.
 */
function VerifyPart({ state, messages, controller, language, fixtureControls: FixtureControls }: VerifyPartProps) {
  const { verify } = state;

  return (
    <>
      {(verify.status === "idle" || verify.status === "failed") && (
        <button type="button" onClick={() => void controller.verify()}>
          {verify.status === "failed" ? messages.buttons.retry : messages.buttons.verify}
        </button>
      )}
      {verify.status === "starting" && <p role="status">{messages.status.starting}</p>}
      {verify.status === "waiting" && (
        <div className="waiting">
          <p role="status">{messages.status.scan}</p>
          <QrCode value={verify.link} label={messages.status.scan} />
          <p>
            <a href={verify.link}>{messages.status.openOnPhone}</a>
          </p>
          {FixtureControls !== undefined && (
            <FixtureControls
              language={language}
              request={() => controller.describeRequest()}
              onPresentation={(presentation) => void controller.usePresentation(presentation)}
            />
          )}
          <button
            type="button"
            onClick={() => {
              controller.cancel();
            }}
          >
            {messages.buttons.cancel}
          </button>
        </div>
      )}
      {verify.status === "attesting" && <p role="status">{messages.status.attesting}</p>}
      {verify.status === "verified" && (
        <p role="status">{messages.status.verified(dateText(messages, verify.validUntil))}</p>
      )}
      {verify.status === "failed" && <p role="alert">{failureText(messages, verify.failure)}</p>}
    </>
  );
}

/**
 * The content of the registration step.
 *
 * @param props The state, texts and controller.
 * @returns The content.
 */
function JoinPart({ state, messages, controller }: PartProps) {
  const { join } = state;
  const ready = state.wallet.status === "connected" && state.verify.status === "verified";

  return (
    <>
      {(join.status === "idle" || join.status === "failed") && (
        <button type="button" disabled={!ready} onClick={() => void controller.join()}>
          {join.status === "failed" ? messages.buttons.retry : messages.buttons.join}
        </button>
      )}
      {join.status === "proving" && <p role="status">{messages.status.proving}</p>}
      {join.status === "joined" && <p role="status">{messages.status.joined(join.transactionId)}</p>}
      {join.status === "already" && <p role="status">{messages.status.already}</p>}
      {join.status === "failed" && <p role="alert">{failureText(messages, join.failure)}</p>}
    </>
  );
}

/**
 * The page: three steps and a panel that explains what each party learned.
 *
 * @param props The services, the starting language and the optional test presentation controls.
 * @returns The page.
 */
export function App({ services, initialLanguage = "zh", fixtureControls }: AppProps) {
  const [language, setLanguage] = useState<Language>(initialLanguage);
  const { state, controller } = useDemo(services);
  const messages = MESSAGES[language];
  const active = currentStep(state);
  const other = LANGUAGES.find((candidate) => candidate !== language) ?? language;

  return (
    <main lang={messages.locale}>
      <header>
        <h1>{messages.title}</h1>
        <p>{messages.subtitle}</p>
        <button
          type="button"
          onClick={() => {
            setLanguage(other);
          }}
        >
          {MESSAGES[language].switchLanguage}
        </button>
      </header>
      <StepPanel step="connect" active={active} messages={messages}>
        <ConnectPart state={state} messages={messages} controller={controller} />
      </StepPanel>
      <StepPanel step="verify" active={active} messages={messages}>
        <VerifyPart
          state={state}
          messages={messages}
          controller={controller}
          language={language}
          fixtureControls={fixtureControls}
        />
      </StepPanel>
      <StepPanel step="join" active={active} messages={messages}>
        <JoinPart state={state} messages={messages} controller={controller} />
      </StepPanel>
      <section className="learned">
        <h2>{messages.learnedTitle}</h2>
        <dl>
          {messages.learned.map((note) => (
            <div key={note.party}>
              <dt>{note.party}</dt>
              <dd>{note.learned}</dd>
            </div>
          ))}
        </dl>
      </section>
    </main>
  );
}
