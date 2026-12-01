import { Notice, type NoticeTone } from '#ui/feedback/index';
import type { ScreenNotice, ScreenTone } from '#ui/screens/document/types';

const TONES = {
  muted: 'neutral',
  wait: 'wait',
  ok: 'ok',
  bad: 'bad',
} as const satisfies Record<Exclude<ScreenTone, 'run'>, NoticeTone>;

/**
 * One plain line, never a box: the house notice in its tone, or, while something runs, the run colour with a spinning ring.
 * @param props The notice.
 * @returns The line.
 */
export const NoticeBlock = ({ notice }: { notice: ScreenNotice }) =>
  notice.tone === 'run' ? (
    <output className="flex min-w-0 items-start gap-2 text-body text-run">
      <span className="inline-flex h-5 items-center">
        <span className="size-3.5 rounded-full border-[1.5px] border-current border-e-transparent motion-safe:animate-spin" />
      </span>
      <span className="min-w-0 break-words">{notice.text}</span>
    </output>
  ) : (
    <Notice tone={TONES[notice.tone]}>{notice.text}</Notice>
  );
