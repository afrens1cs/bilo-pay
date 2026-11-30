import "./globals.css";

export const metadata = {
  title: "School",
  description: "Mock Dance Center Kenya students' portal — pays fees via BiloPay",
};

// Roboto via a plain stylesheet link: next/font/google's Roboto fails to build
// on Vercel's Turbopack ("next/font/google queries have exactly one entry").
export default function RootLayout({ children }) {
  return (
    <html lang="en" className="h-full antialiased">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;700&display=swap" />
      </head>
      <body className="min-h-full font-sans">{children}</body>
    </html>
  );
}
