import { Combobox } from '@base-ui/react/combobox';
import { Select, type SelectOption } from '#ui/field/index';
import { Icon, Search01Icon, Tick02Icon } from '#ui/icon/index';

/** One value from a list: a select for a short list, a field that searches a long one. */
export type PickOneProps = {
  /** Names the control for screen readers, e.g. "Project". */
  label: string;
  /** The value picked; empty while none is. */
  value: string;
  options: readonly SelectOption[];
  onValueChange: (value: string) => void;
  /** What the field says while nothing is picked or typed, e.g. "Choose a project". */
  placeholder: string;
};

/** Up to this many options show as a plain select; more get a search field. */
const SHORT_LIST = 7;

/**
 * A searchable select: a field that narrows the options as one types, with the picked one ticked.
 * @param props The control's name, the value, the options, the change handler and the field's placeholder.
 * @returns The field and its list.
 */
const SearchSelect = ({ label, value, options, onValueChange, placeholder }: PickOneProps) => (
  <Combobox.Root
    items={options}
    value={options.find((option) => option.value === value) ?? null}
    itemToStringLabel={(option: SelectOption) => option.label}
    isItemEqualToValue={(option: SelectOption, picked: SelectOption) =>
      option.value === picked.value
    }
    onValueChange={(next: SelectOption | null) => {
      if (next !== null) onValueChange(next.value);
    }}
  >
    <div className="relative">
      <Icon
        icon={Search01Icon}
        size={14}
        className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-faint"
      />
      <Combobox.Input
        aria-label={label}
        placeholder={placeholder}
        className="h-8 w-full min-w-0 rounded-lg bg-panel ps-8 pe-2.5 font-sans text-body text-ink outline-none inset-ring-[0.5px] inset-ring-faint placeholder:text-faint focus:inset-ring-1 focus:inset-ring-focus focus:ring-3 focus:ring-focus/18"
      />
    </div>
    <Combobox.Portal>
      <Combobox.Positioner align="start" sideOffset={4} className="z-50 outline-none">
        <Combobox.Popup className="max-h-64 w-(--anchor-width) overflow-y-auto rounded-card bg-panel p-1 shadow-pop outline-none">
          <Combobox.Empty className="px-2.5 py-2 text-meta text-muted empty:hidden">
            Nothing matches
          </Combobox.Empty>
          <Combobox.List>
            {(option: SelectOption) => (
              <Combobox.Item
                key={option.value}
                value={option}
                className="grid cursor-default grid-cols-[16px_minmax(0,1fr)] items-center gap-x-2.5 rounded-lg px-2.5 py-1.5 text-body text-ink outline-none select-none data-[highlighted]:bg-hover"
              >
                <Combobox.ItemIndicator className="inline-flex">
                  <Icon icon={Tick02Icon} size={14} />
                </Combobox.ItemIndicator>
                <span className="col-start-2 truncate">{option.label}</span>
              </Combobox.Item>
            )}
          </Combobox.List>
        </Combobox.Popup>
      </Combobox.Positioner>
    </Combobox.Portal>
  </Combobox.Root>
);

/**
 * Picks one value: the house select for a short list, a searchable select for a long one.
 * @param props The control's name, the value, the options, the change handler and the search placeholder.
 * @returns The picker.
 */
export const PickOne = (props: PickOneProps) =>
  props.options.length > SHORT_LIST ? (
    <SearchSelect {...props} />
  ) : (
    <Select
      label={props.label}
      value={props.value}
      options={props.options}
      onValueChange={props.onValueChange}
      placeholder={props.placeholder}
      className="w-full"
    />
  );
