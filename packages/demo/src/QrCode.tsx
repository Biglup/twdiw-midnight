/**
 * \file QrCode.tsx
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

import QRCode from "qrcode";
import { useEffect, useState } from "react";

/** Properties of {@link QrCode}. */
export interface QrCodeProps {
  /** The text the code carries. */
  readonly value: string;
  /** The text a screen reader reads for the image. */
  readonly label: string;
}

/**
 * Shows a text as a QR code, drawn as an SVG image so no canvas is needed.
 *
 * @param props The text and the label.
 * @returns The image, or nothing until it is drawn.
 */
export function QrCode({ value, label }: QrCodeProps) {
  const [source, setSource] = useState<string | undefined>(undefined);

  useEffect(() => {
    let current = true;

    void QRCode.toString(value, { type: "svg", margin: 1, errorCorrectionLevel: "M" }).then((svg) => {
      if (current) {
        setSource("data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg));
      }
    });

    return () => {
      current = false;
    };
  }, [value]);

  return source === undefined ? null : <img className="qr" src={source} alt={label} width={240} height={240} />;
}
