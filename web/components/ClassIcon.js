import { COVER_ICON_COMPONENTS } from './CoverArt';

// A class's icon (lib/classIcon.mjs), drawn at the sidebar's icon size and in the colour its parent sets.
export default function ClassIcon({ name, size = 20, strokeWidth = 1.75, ...rest }) {
  const Icon = COVER_ICON_COMPONENTS[name];
  return Icon ? <Icon size={size} strokeWidth={strokeWidth} aria-hidden="true" {...rest} /> : null;
}
