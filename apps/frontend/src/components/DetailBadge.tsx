import { Badge, Popover, Text, type BadgeProps } from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import classes from "./DetailBadge.module.css";

/**
 * A state badge with one line of detail behind it, or a plain badge when
 * there is none -- a Popover for the reason DropBadge uses one: a tooltip
 * never opens on a phone.
 */
export function DetailBadge({ label, detail, testId, ...badge }: {
  label: string;
  detail: string | null;
  /** The panel's own id is this with "-detail" appended. */
  testId: string;
} & Pick<BadgeProps, "color" | "variant" | "size">) {
  const [opened, { open, close, toggle }] = useDisclosure(false);
  if (detail === null) {
    return <Badge {...badge} data-testid={testId}>{label}</Badge>;
  }
  // Hover only where hovering is real; see DropBadge.
  const hoverable = typeof window !== "undefined"
    && window.matchMedia?.("(hover: hover)").matches === true;
  const hover = hoverable ? { onMouseEnter: open, onMouseLeave: close } : {};

  return (
    <Popover opened={opened} onDismiss={close} position="bottom-end" withArrow shadow="md">
      <Popover.Target>
        <Badge
          {...badge}
          component="button"
          type="button"
          className={classes.badge}
          data-testid={testId}
          {...hover}
          onClick={toggle}
          aria-expanded={opened}
          aria-label={`${label}, ${detail}`}
        >
          {label}
        </Badge>
      </Popover.Target>
      <Popover.Dropdown data-testid={`${testId}-detail`}>
        <Text size="xs">{detail}</Text>
      </Popover.Dropdown>
    </Popover>
  );
}
