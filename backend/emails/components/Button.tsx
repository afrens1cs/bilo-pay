import * as React from 'react';
import { C, FONT } from '../tokens';

// Bulletproof button: a padded <a> inside a table cell with a background colour
// (bgcolor too, for Outlook). 19 + 20 + 19 = 58px tall. Never an image.
export function Button({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <table role="presentation" width="100%" cellPadding={0} cellSpacing={0} border={0}>
      <tbody>
        <tr>
          <td align="center" bgcolor={C.forest} style={{ backgroundColor: C.forest, borderRadius: 16 }}>
            <a href={href} target="_blank" rel="noopener noreferrer"
              style={{ display: 'block', padding: '19px 24px', fontFamily: FONT.body, fontSize: 17, fontWeight: 700, lineHeight: '20px', color: C.lime, textDecoration: 'none', textAlign: 'center', borderRadius: 16 }}>
              {children}
            </a>
          </td>
        </tr>
      </tbody>
    </table>
  );
}
