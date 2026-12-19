繁體中文 | [English](README.en.md)

# twdiw-midnight

在 Midnight 區塊鏈上證明你持有有效的數位憑證皮夾（TWDIW）憑證，每個應用程式只能使用一次，且不會透露你的身分。

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache%202.0-green)](LICENSE)
[![Node.js 22](https://img.shields.io/badge/node-%3E%3D22-blue)](.nvmrc)

> **非官方。** twdiw-midnight 為獨立實作，與數位發展部無隸屬關係，亦未獲其背書。

## 解決什麼問題

有些應用程式需要確保每位參與者只能參加一次，例如票券預售、限量發售、測試網水龍頭（faucet）或贈品活動。要求使用者提供手機號碼或身分證件雖然可行，但應用程式因此必須保管個人資料，而且只要各應用程式都這麼做，就能跨應用程式追蹤同一個人。

twdiw-midnight 只回答一個範圍更小的問題：「這個經過驗證的手機門號，是否已經在這個 app context 中使用過？」目前支援的第一種憑證是門號電子卡。

- **應用程式永遠不會得知門號。** 它只看得到 nullifier（一次性代號）與它預期的綁定值（binding），例如使用者錢包地址的雜湊值。每個部署與每個 app context 的 nullifier 都不同，彼此無法關聯。綁定值是公開的，因此每個 app context 使用新的綁定值，才能讓各次證明維持無法關聯。
- **鏈上只看得到 nullifier**、app context、綁定值與一個粗略的時間界限。簽章、種子（seed）與到期時間都保留在零知識證明之內，不會公開。
- **任何單一驗證者都無法獨自產生核驗憑據。** 必須由 `n` 個彼此獨立的驗證者（operator）中的 `t` 個共同參與，`n` 與 `t` 由部署者決定。
- **驗證者不得保留任何資料。** 驗證者在檢查憑證出示時會看到手機門號，這與任何驗證端相同；在第 1 版中，參與簽署的驗證者也會自行算出持有人的 seed。兩者都不得儲存：一個遭入侵的驗證者，就能把它服務過的持有人的 nullifier 與其門號關聯起來。驗證者不會得知持有人用在哪個應用程式或哪一場預售。

這不是身分證明。它只表示：一個經過驗證的手機門號，在每個 app context 中只能使用一次。

## 開發狀態

目前屬於研究與展示性質。**尚未經過安全稽核，請勿用於正式環境。** 設計仍為草案（見 [DESIGN.md](DESIGN.md)）。

第 1 版的已知限制如下，詳見 [SECURITY.md](SECURITY.md)：

| 限制 | 說明 |
|------|------|
| 可信任的金鑰分發者（trusted dealer） | 所有金鑰由 `keygen` 在單一程序中產生，產生後必須丟棄 PRF 金鑰。目前沒有分散式金鑰產生。 |
| 非盲化計算 | 驗證者會看到明文手機門號，而每個參與簽署的驗證者都會自行算出 seed。一個遭入侵的驗證者就能記錄（手機門號、seed）組合，並把它服務過的持有人在鏈上的 nullifier 與其門號關聯起來。隱私取決於驗證者是否確實遺忘兩者。 |
| 驗證者的獨立性 | `t` 個驗證者串通即可偽造核驗憑據，並以暴力搜尋還原手機門號。 |
| 撤銷有延遲 | 即使門號電子卡已被撤銷或重新發行，核驗憑據在到期前仍然有效。 |
| 無法輪替 | 驗證者、`t` 與 PRF 金鑰皆為固定。更換驗證者組合需要重新部署。 |
| 中繼服務必須像驗證者一樣受信任 | 在持有人取回之前，憑證出示中繼服務（presentation relay）會將憑證出示保存在記憶體中，因此看得到手機門號。nonce 也由中繼服務計算，竄改 nonce 的中繼服務就能取得它經手的憑證出示所對應的 seed。持有人用戶端會偵測到並拒絕該憑證出示，但中繼服務已經持有它。 |
| 應用程式必須鎖定部署 | 應用程式須鎖定部署摘要（digest）與合約地址。nullifier 不包含合約地址，因此以同一份部署檔部署的另一個合約會產生相同的 nullifier。 |
| 綁定值是公開的 | 使用同一個綁定值（例如同一個錢包地址）產生的證明可以被關聯。 |
| 展示頁面的儲存方式 | 展示頁面將持有人密鑰與核驗憑據存放在瀏覽器的 local storage。 |
| 卡片細節尚未確認 | 實際門號電子卡的憑證類型、門號欄位名稱與發行端資訊，在確認之前都只是假設。 |

## 運作方式

### 系統元件

```mermaid
flowchart LR
    W["皮夾 App<br/>數位憑證皮夾"]
    I["發行端<br/>金鑰集、狀態清單"]
    subgraph App["dApp，例如預售頁面"]
        C["持有人用戶端"]
    end
    R["中繼服務 relay"]
    subgraph Ops["t of n 驗證者"]
        O1["驗證者 1<br/>twdiw-verify"]
        O2["驗證者 2<br/>twdiw-verify"]
        On["驗證者 n<br/>twdiw-verify"]
    end
    subgraph Midnight["Midnight 網路"]
        P["Proof server"]
        N["節點"]
        X["Indexer"]
        K["合約"]
    end
    C -- "QR code" --> W
    W -- "憑證出示" --> R
    R -- "憑證出示，僅一次" --> C
    C -- "share 與 sign" --> Ops
    Ops -. "下載" .-> I
    C -- "私密輸入" --> P
    C -- "交易" --> N
    N --- K
    X -- "帳本狀態" --> C
```

- **持有人用戶端**（`@biglup/twdiw-midnight-client`）在持有人的裝置上、於應用程式內執行，負責保管持有人密鑰、seed 與核驗憑據，並在取得核驗憑據期間於記憶體中保存一把臨時的加密金鑰。
- **憑證出示中繼服務**接收皮夾以 OID4VP `direct_post` 送出的回應，並只交給持有人用戶端一次。它包含在 operator 套件中。
- **驗證者**各自以 [twdiw-verify](https://github.com/Biglup/twdiw-verify) 驗證憑證出示，回傳門檻 PRF 的份額與 DLEQ 證明，並以 Jubjub Schnorr 金鑰簽署核驗憑據。這兩份回應都會以持有人用戶端的加密金鑰加密。
- **合約**記錄驗證者的公鑰與 `t`，並為每位持有人在每個 app context 中記錄一個 nullifier，連同該證明的綁定值。

在展示頁面中，交易由 Lace 錢包送出，錢包也可能使用其設定的 proof server。

### 端到端流程

```mermaid
sequenceDiagram
    participant C as 持有人用戶端
    participant W as 皮夾 App
    participant R as 中繼服務
    participant O as 驗證者（t of n）
    participant P as Proof server
    participant K as 合約
    C->>C: 產生 holderSecret 與加密金鑰
    C->>R: 開啟工作階段（holderCommitment、encryptionKey）
    R-->>C: 請求連結
    C->>W: QR code
    W->>R: 憑證出示，nonce 綁定 holderCommitment 與 encryptionKey
    R-->>C: 憑證出示（僅一次）
    C->>O: GET /v1/info
    O-->>C: 部署
    C->>C: 只保留符合鎖定摘要的驗證者、檢查 nonce
    C->>O: POST /v1/share（encryptionKey）
    O->>O: 以 twdiw-verify 驗證
    O-->>C: 加密的 PRF partial + DLEQ 證明
    C->>C: 解密、檢查證明、組合出 seed
    C->>O: POST /v1/sign（partials、encryptionKey）
    O-->>C: 加密的簽章、seed、到期時間
    C->>C: 解密、檢查簽章、儲存核驗憑據
    Note over C,K: 之後，每個 app context 一次
    C->>P: 私密輸入、綁定值
    P-->>C: 零知識證明
    C->>K: 附綁定值的交易
    K->>K: t 個簽章、時間界限、新的 nullifier
    K-->>C: 已記錄 nullifier 與其綁定值
```

1. 持有人用戶端產生隨機的 `holderSecret`、其承諾值（commitment），以及一把臨時的 X25519 加密金鑰。中繼服務建立 OID4VP 請求，其 nonce 綁定該承諾值、該加密金鑰、部署與請求時間。憑證出示即使被複製，仍會揭露其中的手機門號，但其他人無法藉此取得任何 partial、seed 或簽章，因為驗證者會拒絕搭配其他金鑰的請求，並以這把金鑰加密回應。
2. 用戶端向驗證者查詢 `/v1/info`，只保留回報的部署符合應用程式所鎖定摘要的驗證者。它會檢查憑證出示帶有自己的 nonce，否則以 `PRESENTATION_NOT_BOUND` 拒絕。接著向 `t` 個驗證者索取 PRF partial。每個驗證者以 twdiw-verify 驗證憑證出示（發行端簽章、受信任的發行端、有效期限、狀態清單、持有人簽章、audience 與 nonce），再回傳自己的 partial 與 DLEQ 證明，並以用戶端的金鑰加密（X25519、HKDF-SHA256、ChaCha20-Poly1305）。
3. 用戶端解密並檢查每一份證明，將各 partial 組合成 seed，接著請 `t` 個驗證者簽署。每個驗證者會再次檢查憑證出示與各 partial，自行算出 seed，然後對持有人承諾值、seed、到期時間與憑證類型簽章，並將簽章、seed 與到期時間以用戶端的金鑰加密後回傳。少於 `t` 個驗證者無法算出 seed。
4. 當應用程式要求時，用戶端以零知識證明表明：至少有 `t` 個合約列出的不同驗證者簽署過、自己知道承諾值背後的密鑰，且核驗憑據尚未到期。證明帶有應用程式預期的公開綁定值，例如接收門票的錢包地址的雜湊值。合約將 `nullifier = hash(deploymentId, seed, appContext)` 與該綁定值一併記錄，同一個 nullifier 第二次出現時，會以 `Nullifier already used` 拒絕。應用程式只在帳本將回報的 nullifier 對應到它預期的綁定值時才接受。

完整協定請見 [DESIGN.md](DESIGN.md)，中繼服務的協定請見 [docs/presentation-relay.md](docs/presentation-relay.md)。

### 哪些資料保持私密

```mermaid
flowchart LR
    subgraph Device["持有人裝置，私密"]
        S["holderSecret、seed"]
        A["expiry、簽章"]
    end
    Z["零知識證明"]
    subgraph Chain["Midnight，公開"]
        U["nullifier"]
        V["appContext、validUntil"]
        B["binding"]
    end
    S --> Z
    A --> Z
    Z --> U
    Z --> V
    Z --> B
```

| 參與方 | 會得知 | 不會得知 |
|--------|--------|----------|
| 憑證出示中繼服務 | 保存期間的憑證出示，因此也包括手機門號。竄改 nonce 的中繼服務可能取得 seed，持有人用戶端會偵測到 | 遵守協定時，不會得知 partial、seed 或簽章；交付一次之後的任何資料 |
| 每個驗證者 | 手機門號、持有人承諾值、請求時間與 seed，皆必須遺忘。一個遭入侵的驗證者就能把它服務過的持有人的 nullifier 與其門號關聯起來 | 持有人向哪個應用程式或哪場預售證明 |
| 鏈上觀察者 | nullifier、app context、綁定值、粗略的時間界限 | 手機門號、seed、到期時間、由哪些驗證者簽署 |
| 應用程式 | 一張有效的門號電子卡在其 app context 中使用過一次，以及它預期的綁定值 | 手機門號、核驗憑據內容、由哪些驗證者簽署 |

## 套件

| 套件 | 用途 |
|------|------|
| [`core`](packages/core) | 共用密碼學元件：門檻 PRF、Shamir 份額、DLEQ 證明、Jubjub Schnorr 簽章、可信任的金鑰分發者。 |
| [`contract`](packages/contract) | Compact 合約（每個 app context 只接受一次證明）與部署指令。 |
| [`operator`](packages/operator) | 驗證者服務與憑證出示中繼服務，並提供 `keygen` 與 `relay-key` 指令。 |
| [`client`](packages/client) | 持有人函式庫：憑證出示工作階段、向 `t` of `n` 驗證者取得核驗憑據、向應用程式證明。 |
| [`fixtures`](packages/fixtures) | 以測試專用金鑰簽署的合成皮夾憑證。 |
| [`demo`](packages/demo) | 預售展示頁面，提供繁體中文與英文介面。 |
| [`e2e`](e2e) | 在本機 Midnight 網路上執行的端到端測試。 |

## 快速開始

需求：

- Node.js 22（見 [`.nvmrc`](.nvmrc)）
- Compact 開發工具，toolchain 版本 0.37.0，並已加入 `PATH`
- Docker，用於本機 Midnight 網路

安裝、建置與測試。`npm test` 不需要 Docker，也不需要連線至任何網路。

```sh
npm ci
npm run build
npm test
```

在本機 Midnight 網路上執行 2 of 3 部署。端到端測試會產生金鑰、啟動三個驗證者、部署合約、以合成的憑證出示取得核驗憑據，並對數個 app context 進行證明：

```sh
npm run env:up
npm run test:e2e
npm run env:down
```

以測試模式開啟展示頁面。此模式會在程序內啟動測試用驗證者與中繼服務，並提供 **Use test presentation** 按鈕，因此驗證步驟不需要皮夾 App。加入預售的步驟仍需要 Lace 錢包與已部署的合約。

```sh
npm run dev:fixtures -w packages/demo
```

建立正式部署的金鑰、執行驗證者與部署合約，請參閱 [docs/deploying.md](docs/deploying.md) 與 [docs/operators.md](docs/operators.md)。應用程式以部署摘要鎖定部署，這也是用戶端必填的 `expectedDeployment`，任何人都能從公開的部署檔算出：

```sh
npm run operator -- digest --deployment /absolute/path/deployment/deployment.json
```

應用程式也須鎖定合約地址，並選擇每次證明所帶的綁定值，例如使用者 shielded 地址的 `claimBinding`，或由應用程式發出的工作階段 ID。詳見 [docs/integrating.md](docs/integrating.md)。開發時的檢查指令：

```sh
npm run lint
npm run typecheck
```

## 範例：公平的票券預售

某場地要販售 500 張門票，希望在預售階段阻擋機器人與黃牛。其票務合作夥伴部署合約時，選擇三個彼此獨立的驗證者、門檻為 2、核驗憑據有效期 30 天，app context 為 `show-2027-03-presale`。

1. 樂迷點選「開始驗證」，以皮夾 App 掃描 QR code，並同意分享門號電子卡。
2. 驗證者完成驗證，樂迷的裝置取得核驗憑據。
3. 加入預售時，裝置向合約證明這份核驗憑據，在 proof server 上只需數秒。證明綁定樂迷的錢包地址，場地方只接受該地址的登記。
4. 以同一個門號再試一次，會得到相同的 nullifier，頁面顯示「已登記」。

場地方只會知道有一個經過驗證的門號以該錢包地址參加過一次，驗證者也不會得知是哪一場預售。下週的贈品活動或另一場限量發售，只要使用不同的 app context，同一份核驗憑據就能再次使用，而且只要第二次證明不重複使用相同的綁定值，產生的 nullifier 與前一次無法關聯。[docs/demo.md](docs/demo.md) 中的展示頁面實作了這個流程。

## 文件

以下文件目前僅提供英文版。

| 文件 | 內容 |
|------|------|
| [DESIGN.md](DESIGN.md) | 設計、參數與威脅模型 |
| [RESEARCH.md](RESEARCH.md) | Midnight 的能力評估與其他考量過的方案 |
| [docs/deploying.md](docs/deploying.md) | 選擇 `n` 與 `t`、產生金鑰、部署合約 |
| [docs/operators.md](docs/operators.md) | 執行驗證者：設定、介面、日誌規則、TLS |
| [docs/presentation-relay.md](docs/presentation-relay.md) | 憑證出示如何從皮夾傳到持有人用戶端 |
| [docs/integrating.md](docs/integrating.md) | 在應用程式中整合：app context、核驗憑據、證明、nullifier |
| [docs/local-network.md](docs/local-network.md) | 本機 Midnight 網路、端到端測試、電路規模與量測數據 |
| [docs/demo.md](docs/demo.md) | 預售展示頁面及其設定 |
| [SECURITY.md](SECURITY.md) | 回報安全漏洞與第 1 版的限制 |

## 相關資源

- [twdiw-verify](https://github.com/Biglup/twdiw-verify)：每個驗證者使用的驗證函式庫。這是一套可攜式 C99 函式庫，提供 TypeScript、Python、Rust、Java、Go 與 .NET 的[語言綁定](https://github.com/Biglup/twdiw-verify/tree/main/bindings)。本儲存庫透過 npm 使用其 TypeScript 綁定 `@biglup/twdiw-verify`。

## 安全性

請依照 [SECURITY.md](SECURITY.md) 的說明私下回報安全漏洞。請勿開立公開 issue，也請勿寄送真實的憑證、手機門號或金鑰。

## 授權

[Apache License 2.0](LICENSE)。
