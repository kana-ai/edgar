import {
  Crumb,
  HREF,
  PageHeader,
  ScreenFrame,
  type ScreenNav,
  Skeleton,
} from '#ui/screens/frame/index';
import { cn } from '#ui/styling/index';
import { SIDE_PANEL } from '#ui/surfaces/index';

/** The frame around the loading question: navigation and the signed-in person. */
export type AnswerSkeletonProps = {
  nav: ScreenNav;
  waitingCount: number;
  accountName: string;
};

const ROWS = [120, 150, 190];

/**
 * The answer page while its question loads: bars in the shape of the question, its answers and the run beside it.
 * @param props The navigation and the signed-in person.
 * @returns The loading Answer screen.
 */
export const AnswerSkeleton = ({ nav, waitingCount, accountName }: AnswerSkeletonProps) => (
  <ScreenFrame
    current="home"
    waitingCount={waitingCount}
    accountName={accountName}
    nav={nav}
    detail={
      <aside aria-hidden="true" className={cn(SIDE_PANEL, 'gap-4 p-4 @max-xl:hidden')}>
        <Skeleton width={200} />
        <Skeleton width={280} />
        <Skeleton width={240} />
      </aside>
    }
  >
    <PageHeader>
      <Crumb parent="Home" parentHref={HREF.home} current="Question" />
    </PageHeader>
    <output
      aria-busy="true"
      aria-label="Loading the question"
      className="flex min-h-0 flex-1 justify-center overflow-hidden px-10 pt-16 pb-10 max-sm:px-4 max-sm:pt-8"
    >
      <div className="flex w-full max-w-150 flex-col">
        <Skeleton width={240} />
        <Skeleton width={420} className="mt-4 h-5.5 max-w-full" />
        <Skeleton width={520} className="mt-5 max-w-full" />
        <Skeleton width={380} className="mt-2.5 max-w-full" />
        <div className="mt-7 flex flex-col rounded-card p-1 inset-ring-[0.5px] inset-ring-line">
          {ROWS.map((width) => (
            <div key={width} className="flex flex-col gap-2 px-3 py-3 ps-10.5">
              <Skeleton width={width} />
              <Skeleton width={width + 60} className="h-2 max-w-full" />
            </div>
          ))}
        </div>
        <Skeleton width={600} className="mt-4 h-10 max-w-full rounded-control" />
      </div>
    </output>
  </ScreenFrame>
);
