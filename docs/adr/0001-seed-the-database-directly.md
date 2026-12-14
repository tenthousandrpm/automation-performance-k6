# Seed the database directly, not through the API

The Dataset is generated with a fixed random seed straight into PostgreSQL, saved as a snapshot, and restored before every measured run. Every run needs the same starting point, and creating this much data through the API would be slow, mostly because each registration hashes a password.

## Considered Options

- **Create the data through the API**: works with any RealWorld implementation and is how automation-api-pytest does it, but is too slow at this size.
- **Keep the data from the previous run**: needs no restore, but writes make the database grow, so later runs would not be comparable.

## Consequences

- The seed depends on the Backend's table structure. Moving the Backend to a new version can mean updating the seed and taking a new snapshot.
- Changing the Dataset makes earlier results and the Baseline incomparable, so both must be measured again.
