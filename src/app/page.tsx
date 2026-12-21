const modules = [
  'QR Ordering',
  'POS & Billing',
  'Kitchen Display',
  'Inventory',
  'CRM & Loyalty',
  'Reservations',
  'Delivery',
  'Multi-Branch',
]

export default function HomePage() {
  return (
    <main className="container flex min-h-screen flex-col items-center justify-center gap-8 py-16 text-center">
      <span className="rounded-full bg-restaurant-50 px-3 py-1 text-sm font-medium text-restaurant-700">
        Coming soon
      </span>
      <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">RestroOS</h1>
      <p className="max-w-xl text-lg text-muted-foreground">
        A complete restaurant management ecosystem, from QR ordering and POS to kitchen
        display, inventory and multi-branch management.
      </p>
      <ul className="flex max-w-2xl flex-wrap justify-center gap-2">
        {modules.map((name) => (
          <li
            key={name}
            className="rounded-md border bg-card px-3 py-1.5 text-sm text-card-foreground"
          >
            {name}
          </li>
        ))}
      </ul>
    </main>
  )
}
