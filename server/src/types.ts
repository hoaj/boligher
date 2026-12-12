/** Subset of the fields returned by apify/facebook-groups-scraper. */
export interface FacebookGroupPost {
  facebookUrl?: string;
  url?: string;
  /** ISO timestamp of the post. */
  time?: string;
  text?: string;
  id?: string;
  legacyId?: string;
  user?: { id?: string; name?: string; profilePic?: string };
  /** Present when the post is a reshare — holds the original post's text. */
  sharedPost?: {
    text?: string;
    url?: string;
    time?: string;
    user?: { id?: string; name?: string };
    [key: string]: unknown;
  };
  attachments?: Array<Record<string, unknown>>;
  likesCount?: number;
  sharesCount?: number;
  commentsCount?: number;
  groupTitle?: string;
  inputUrl?: string;
  media?: Array<Record<string, unknown>>;
  topComments?: Array<Record<string, unknown>>;
  /** The actor returns plenty more; keep the rest around untyped. */
  [key: string]: unknown;
}
