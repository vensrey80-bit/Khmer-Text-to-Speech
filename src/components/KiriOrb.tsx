import React from "react";
import { getKiriOrbPalette } from "../data/kiriStudioStyle";

interface KiriOrbProps {
  voiceName: string;
  size?: number;
}

export const KiriOrb: React.FC<KiriOrbProps> = ({ voiceName, size = 20 }) => {
  const palette = getKiriOrbPalette(voiceName);
  return (
    <span
      aria-hidden="true"
      className="relative block shrink-0 overflow-hidden select-none rounded-full"
      style={{
        width: size,
        height: size,
        background: palette.base,
      }}
    >
      <span
        className="absolute -inset-1/4"
        style={{
          background: palette.overlay,
          filter: "blur(2.4px)",
        }}
      />
    </span>
  );
};
