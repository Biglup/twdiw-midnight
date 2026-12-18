/**
 * \file i18n.ts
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

import type { DemoFailure } from "./errors.js";

/** The languages of the page. */
export type Language = "zh" | "en";

/** The languages in the order the page offers them. */
export const LANGUAGES: readonly Language[] = ["zh", "en"];

/** One party and what it learned during the flow. */
export interface PartyNote {
  /** The party's name. */
  readonly party: string;
  /** What it learned. */
  readonly learned: string;
}

/** Every text of the page in one language. */
export interface Messages {
  /** The BCP 47 tag used to format dates. */
  readonly locale: string;
  /** The page title. */
  readonly title: string;
  /** The line under the title. */
  readonly subtitle: string;
  /** The name of the language the other button switches to. */
  readonly switchLanguage: string;
  /** The heading of each step. */
  readonly steps: { readonly connect: string; readonly verify: string; readonly join: string };
  /** The explanation under each step heading. */
  readonly stepHelp: { readonly connect: string; readonly verify: string; readonly join: string };
  /** Button labels. */
  readonly buttons: {
    readonly connect: string;
    readonly verify: string;
    readonly cancel: string;
    readonly join: string;
    readonly retry: string;
  };
  /** Status lines. */
  readonly status: {
    readonly connecting: string;
    readonly connected: (name: string) => string;
    readonly starting: string;
    readonly scan: string;
    readonly openOnPhone: string;
    readonly attesting: string;
    readonly verified: (date: string) => string;
    readonly proving: string;
    readonly joined: (transactionId: string) => string;
    readonly already: string;
  };
  /** The text of each failure. */
  readonly failures: Readonly<Record<DemoFailure, string>>;
  /** The heading of the panel that explains what each party learned. */
  readonly learnedTitle: string;
  /** What each party learned. */
  readonly learned: readonly PartyNote[];
  /** The text shown when the page cannot start because its configuration is wrong. */
  readonly configurationError: string;
}

/** The text of the page in Traditional Chinese and English. */
export const MESSAGES: Readonly<Record<Language, Messages>> = {
  zh: {
    locale: "zh-TW",
    title: "演出預售",
    subtitle: "以數位憑證皮夾驗證門號，每個門號只能登記一次，且不會公開門號。",
    switchLanguage: "English",
    steps: { connect: "1. 連接錢包", verify: "2. 驗證", join: "3. 加入預售" },
    stepHelp: {
      connect: "連接 Lace 錢包，用於送出登記交易。",
      verify: "用數位憑證皮夾掃描 QR Code，出示門號電子卡，取得有效期間內的核驗憑據。",
      join: "以核驗憑據登記預售。同一個預售只能登記一次。"
    },
    buttons: { connect: "連接 Lace", verify: "開始驗證", cancel: "取消", join: "加入預售", retry: "重試" },
    status: {
      connecting: "正在連接錢包…",
      connected: (name) => `已連接 ${name}`,
      starting: "正在建立驗證請求…",
      scan: "請用數位憑證皮夾掃描 QR Code。",
      openOnPhone: "在手機上開啟錢包",
      attesting: "正在向驗證者取得核驗憑據…",
      verified: (date) => `已驗證，有效至 ${date}`,
      proving: "正在產生證明並送出，請稍候…",
      joined: (transactionId) => `已加入預售。交易編號：${transactionId}`,
      already: "已登記"
    },
    failures: {
      WALLET_MISSING: "找不到 Midnight 錢包，請先安裝 Lace。",
      WALLET_REJECTED: "錢包拒絕了請求。",
      WALLET_FAILED: "錢包無法完成請求。",
      NETWORK_MISMATCH: "錢包連接的網路與此頁面不同。",
      NOT_ENOUGH_OPERATORS: "可用的驗證者不足，請稍後再試。",
      DEPLOYMENT_MISMATCH: "驗證者的設定不一致，已停止。",
      PHONE_NUMBER_UNREADABLE: "出示的憑證沒有可讀的門號。",
      RELAY_FAILED: "無法連上中繼服務，請稍後再試。",
      PRESENTATION_TIMEOUT: "等待逾時，請重新開始驗證。",
      PRESENTATION_EXPIRED: "驗證請求已過期，請重新開始驗證。",
      PRESENTATION_NOT_BOUND: "錢包的回應不是為此頁面產生的，因此沒有送給驗證者。請重新開始驗證。",
      ATTESTATION_EXPIRED: "核驗憑據已過期，請重新驗證。",
      PROOF_FAILED: "無法完成登記，請稍後再試。",
      UNKNOWN: "發生未預期的錯誤。",
      ALREADY_REGISTERED: "已登記"
    },
    learnedTitle: "各方得知什麼",
    learned: [
      { party: "你的裝置", learned: "保管你的秘密與核驗憑據，只交給你的錢包產生證明。" },
      {
        party: "中繼服務",
        learned: "短暫轉交錢包送出的內容，取走一次後即刪除，不寫入磁碟，日誌不含任何內容。"
      },
      {
        party: "驗證者",
        learned:
          "驗證當下會看到你的門號，事後不應保存任何資料。第 1 版中每個簽署的驗證者也會算出你的種子，若有所保留，便能將你的一次性代號連結到門號。少於門檻數量的驗證者無法產生核驗憑據。"
      },
      {
        party: "區塊鏈與合約",
        learned:
          "看到每個預售各不相同的一次性代號、預售名稱、粗略的時間界限，以及已連接錢包屏蔽地址的雜湊值，可藉此連結該錢包的各次證明。看不到門號。"
      },
      {
        party: "預售主辦方",
        learned: "只知道有一位通過驗證的持有人登記了一次，並只接受證明中綁定的錢包地址所做的登記。"
      }
    ],
    configurationError: "頁面設定有誤："
  },
  en: {
    locale: "en-GB",
    title: "Show pre-sale",
    subtitle:
      "Verify your phone number with the Digital Identity Wallet. One registration per number, and the number stays private.",
    switchLanguage: "繁體中文",
    steps: { connect: "1. Connect wallet", verify: "2. Verify", join: "3. Join pre-sale" },
    stepHelp: {
      connect: "Connect Lace, which sends the registration transaction.",
      verify:
        "Scan the QR code with the Digital Identity Wallet and present your phone number card to get an attestation.",
      join: "Register for the pre-sale with the attestation. Each pre-sale accepts one registration."
    },
    buttons: {
      connect: "Connect Lace",
      verify: "Start verification",
      cancel: "Cancel",
      join: "Join pre-sale",
      retry: "Try again"
    },
    status: {
      connecting: "Connecting to the wallet...",
      connected: (name) => `Connected to ${name}`,
      starting: "Preparing the request...",
      scan: "Scan the QR code with the Digital Identity Wallet.",
      openOnPhone: "Open the wallet on this phone",
      attesting: "Collecting the attestation from the operators...",
      verified: (date) => `Verified, valid until ${date}`,
      proving: "Creating the proof and sending it, please wait...",
      joined: (transactionId) => `Joined the pre-sale. Transaction: ${transactionId}`,
      already: "Already registered"
    },
    failures: {
      WALLET_MISSING: "No Midnight wallet found. Install Lace first.",
      WALLET_REJECTED: "The wallet declined the request.",
      WALLET_FAILED: "The wallet could not complete the request.",
      NETWORK_MISMATCH: "The wallet is on a different network than this page.",
      NOT_ENOUGH_OPERATORS: "Not enough operators are available. Try again later.",
      DEPLOYMENT_MISMATCH: "The operators disagree about their setup, so the page stopped.",
      PHONE_NUMBER_UNREADABLE: "The presented credential has no readable phone number.",
      RELAY_FAILED: "The relay could not be reached. Try again later.",
      PRESENTATION_TIMEOUT: "Waiting timed out. Start the verification again.",
      PRESENTATION_EXPIRED: "The request expired. Start the verification again.",
      PRESENTATION_NOT_BOUND:
        "The wallet's answer was not made for this page, so nothing was sent to the operators. Start again.",
      ATTESTATION_EXPIRED: "The attestation has expired. Verify again.",
      PROOF_FAILED: "The registration could not be completed. Try again later.",
      UNKNOWN: "Something unexpected went wrong.",
      ALREADY_REGISTERED: "Already registered"
    },
    learnedTitle: "What each party learned",
    learned: [
      {
        party: "Your device",
        learned: "Keeps your secret and attestation; they are given only to your wallet to make the proof."
      },
      {
        party: "Relay",
        learned:
          "Briefly hands on what the wallet sent. It is collected once and then deleted, never written to disk or logged."
      },
      {
        party: "Operators",
        learned:
          "See your phone number while checking it and must keep nothing afterwards. In version 1 each operator that signs also computes your seed, so one that kept them could link your one-time codes to the number. Fewer operators than the threshold cannot create an attestation."
      },
      {
        party: "Blockchain and contract",
        learned:
          "A one-time code that differs for every pre-sale, the pre-sale name, a coarse time bound and a hash of the connected wallet's shielded address, which links that wallet's proofs. Never the phone number."
      },
      {
        party: "Pre-sale organiser",
        learned:
          "Only that one verified holder registered once. It accepts the registration only for the wallet address bound in the proof."
      }
    ],
    configurationError: "The page is not configured correctly:"
  }
};
