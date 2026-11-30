import React from 'react';
import type { AppSettings } from '../../types';
import { SettingsCard } from '../SettingsControls';

export interface InstructionsSectionProps {
  draft: AppSettings;
  patch: (partial: Partial<AppSettings>) => void;
}

export const InstructionsSection: React.FC<InstructionsSectionProps> = ({
  draft,
  patch,
}) => {
  const globalInstructionsValue =
    draft.globalInstructions ?? draft.customInst ?? '';

  return (
    <div className="space-y-3" data-testid="settings-section-instructions">
      <SettingsCard>
        {/* Global Instructions */}
        <div className="pt-2.5">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[13.5px] font-medium text-[var(--ink)]">
              Global Instructions
            </span>
            <span
              data-testid="global-instructions-counter"
              className="font-mono text-[11px] text-[var(--ink-dim)] tabular-nums"
            >
              {globalInstructionsValue.length}/3000
            </span>
          </div>
          <textarea
            rows={4}
            data-testid="global-instructions-textarea"
            value={globalInstructionsValue}
            maxLength={3000}
            placeholder="আমাকে বাংলায় উত্তর দাও…"
            onChange={(e) => {
              const val = e.target.value.slice(0, 3000);
              patch({
                globalInstructions: val,
                customInst: val,
              });
            }}
            className="cs-textarea w-full text-xs sm:text-[13px] leading-relaxed"
          />
        </div>
      </SettingsCard>
    </div>
  );
};
