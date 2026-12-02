import { ArrowUpRight01Icon, Cancel01Icon, Icon } from '#ui/icon/index';
import { Dialog } from '#ui/surfaces/index';
import type { Attachment as Image } from './types';

const LINK =
  'inline-flex h-8 items-center gap-1.5 rounded-control px-2.5 text-body font-medium text-ink no-underline outline-none hover-fine:hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus';

/**
 * An image sent with a message: a fixed 240 by 150 thumbnail, so the thread never jumps as it loads, with an edge over it that shows around an image of the surface's own colour, that opens the whole image; Escape closes it.
 * @param props The image.
 * @returns The thumbnail and its viewer.
 */
export const Attachment = ({ image }: { image: Image }) => (
  <Dialog.Root>
    <Dialog.Trigger
      aria-label={`Open ${image.alt}`}
      className="relative block h-[150px] w-60 shrink-0 cursor-zoom-in overflow-hidden rounded-[12px] border-0 bg-canvas p-0 outline-none after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:inset-ring after:inset-ring-faint focus-visible:ring-2 focus-visible:ring-focus"
    >
      <img src={image.src} alt={image.alt} className="block size-full object-cover" />
      {image.progress < 1 ? (
        <progress
          aria-label="Upload"
          value={image.progress}
          className="absolute inset-x-0 bottom-0 block h-[3px] w-full appearance-none border-0 bg-line [&::-moz-progress-bar]:bg-run [&::-webkit-progress-bar]:bg-line [&::-webkit-progress-value]:bg-run"
        />
      ) : null}
    </Dialog.Trigger>
    <Dialog.Popup className="w-[960px] overflow-hidden">
      <div className="flex h-11 items-center gap-2 ps-4 pe-1.5">
        <Dialog.Title className="m-0 min-w-0 flex-1 truncate p-0 text-body font-medium">
          {image.alt}
        </Dialog.Title>
        <a href={image.src} target="_blank" rel="noreferrer" className={LINK}>
          <Icon icon={ArrowUpRight01Icon} size={14} />
          Open in a new tab
        </a>
        <Dialog.Close
          aria-label="Close"
          className={`${LINK} w-8 justify-center border-0 bg-transparent p-0`}
        >
          <Icon icon={Cancel01Icon} size={16} />
        </Dialog.Close>
      </div>
      <img
        src={image.src}
        alt={image.alt}
        className="block max-h-[calc(100dvh-120px)] w-full min-w-0 bg-canvas object-contain"
      />
    </Dialog.Popup>
  </Dialog.Root>
);
