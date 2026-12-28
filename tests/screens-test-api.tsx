import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import BalanceCard from '../src/ui/BalanceCard';
import ReviewRecipients from '../src/ui/ReviewRecipients';

/** The first drawing of the real components, before any timer or click. */
export const balanceCardHtml = (props: ComponentProps<typeof BalanceCard>) => renderToStaticMarkup(<BalanceCard {...props} />);
export const reviewHtml = (props: ComponentProps<typeof ReviewRecipients>) => renderToStaticMarkup(<ReviewRecipients {...props} />);
