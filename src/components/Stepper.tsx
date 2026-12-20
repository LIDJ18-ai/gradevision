import { Check } from 'lucide-react';

export type WizardStage = 'capture' | 'identify' | 'options' | 'result';

const STEPS: { stage: WizardStage; label: string }[] = [
  { stage: 'capture', label: 'Photo' },
  { stage: 'identify', label: 'Identify' },
  { stage: 'options', label: 'Finish & condition' },
  { stage: 'result', label: 'Price' },
];

export default function Stepper({ current }: { current: WizardStage }) {
  const currentIndex = STEPS.findIndex((step) => step.stage === current);
  return (
    <div className="border-b border-ink-800/70 bg-ink-950/50">
      <ol className="mx-auto flex max-w-7xl items-center gap-1.5 px-4 py-3 sm:gap-3 sm:px-6">
        {STEPS.map((step, index) => {
          const done = index < currentIndex;
          const active = index === currentIndex;
          return (
            <li key={step.stage} className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-3">
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-bold ${
                  done
                    ? 'border-accent-500/40 bg-accent-500/15 text-accent-400'
                    : active
                      ? 'border-accent-400 bg-accent-400 text-ink-950'
                      : 'border-ink-600 bg-ink-900 text-ink-400'
                }`}
              >
                {done ? <Check size={13} strokeWidth={3} /> : index + 1}
              </span>
              <span
                className={`truncate text-[11px] font-semibold sm:text-xs ${
                  active ? 'text-white' : done ? 'text-accent-300' : 'text-ink-400'
                }`}
              >
                {step.label}
              </span>
              {index < STEPS.length - 1 && <span className="h-px min-w-2 flex-1 bg-ink-700" aria-hidden="true" />}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
