import { AnswerLoading } from '#web/components/screens/answer';

/**
 * A question while it loads: the answer screen's own skeleton, not the run page's.
 * @returns The loading Answer page.
 */
export default function Loading() {
  return <AnswerLoading />;
}
