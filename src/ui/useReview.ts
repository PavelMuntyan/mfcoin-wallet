import { useEffect, useState } from 'react';
import { sendChainRequest } from './api';

export function dropReview(reviewId: string): void {
  void sendChainRequest({ type: 'chain.dropReview', request: { reviewId } }).catch(() => undefined);
}

/**
 * A review that is no longer on the screen (Back, an edit, another account, a lock) cannot be signed later: the
 * background forgets it. Only a review whose signature was confirmed goes on, between `begin` and `end`.
 */
export function useReview(reviewId: string | undefined) {
  const [signing] = useState(() => {
    let current = '';
    return {
      begin(id: string): void { current = id; },
      /** There is an answer. After a wrong password a review that was left meanwhile would still be open. */
      end(id: string): void {
        if (current !== id) dropReview(id);
        else current = '';
      },
      left(id: string): void {
        if (current === id) current = '';
        else dropReview(id);
      }
    };
  });
  useEffect(() => reviewId ? () => signing.left(reviewId) : undefined, [reviewId]);
  return signing;
}
