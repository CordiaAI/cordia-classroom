import { useAvatar } from '../lib/useAvatar';

// The account's photo inside an avatar circle (lib/useAvatar.js), or `children` (initials or the person icon) when
// there is none or it can't load. The circle itself (size, glass) belongs to the caller.
export default function AvatarPhoto({ children }) {
  const { src, onError } = useAvatar();
  if (!src) return children;
  return <img className="c-avatar-photo" src={src} alt="" referrerPolicy="no-referrer" decoding="async" draggable={false} onError={onError} />;
}
