"""What the Dataset contains. The same seed always gives the same rows.

`src/data/dataset.ts` relies on the number of users, their emails and password, the number of
articles, their slugs and how popularity is distributed, so change both files together.
"""

import random
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

from django.contrib.auth.hashers import make_password

SEED = 20260101

USERS = 1_000
ARTICLES = 10_000
COMMENTS = 50_000
FAVORITES = 100_000
FOLLOWS = 20_000
TAGS = 200

# Shared by every user. It only protects generated data.
PASSWORD = "dataset-password"
# A fixed salt, so that the hash is the same every time. Hashed once, because hashing is slow.
PASSWORD_SALT = "performancedataset1234"

# Lower values concentrate more activity on the most popular articles and authors.
POPULARITY_SPREAD = 20

# Fixed dates, so that the Dataset doesn't depend on when it is generated.
USERS_JOIN_FROM = datetime(2023, 1, 1, tzinfo=UTC)
ARTICLES_FROM = datetime(2024, 1, 1, tzinfo=UTC)
END = datetime(2026, 1, 1, tzinfo=UTC)

WORDS = (
    "a about after again all also always an and any are around as at back be because been before "
    "better between both build but by can change clear code come could data day different do down "
    "each early easy end even every example fast few find first follow for from get give go good "
    "great group have help here high how idea if in into is it just keep know large last later "
    "learn less like line little long look make many may measure more most much must need never "
    "new next no not now number of often on one only open or order other our out over part people "
    "place plan point problem question read real reason result right run same see should show "
    "simple slow small so some start still story such system take test than that the their then "
    "there these they thing think this time to together too try turn under until up use very wait "
    "want way we well what when where which while who why will with without work world write year "
    "you"
).split()

Row = tuple[object, ...]

# The columns each table must have, in the order the rows below use.
COLUMNS = {
    "accounts_user": {
        "id": "bigint not null",
        "password": "character varying(128) not null",
        "last_login": "timestamp with time zone",
        "is_superuser": "boolean not null",
        "is_staff": "boolean not null",
        "is_active": "boolean not null",
        "date_joined": "timestamp with time zone not null",
        "email": "character varying(254) not null",
        "username": "character varying(60) not null",
        "bio": "text not null",
        "image": "character varying(200)",
    },
    # `from_user_id` is the author being followed, and `to_user_id` is the follower.
    "accounts_user_followers": {
        "id": "bigint not null",
        "from_user_id": "bigint not null",
        "to_user_id": "bigint not null",
    },
    "articles_tag": {
        "id": "bigint not null",
        "name": "character varying(100) not null",
    },
    "articles_article": {
        "id": "bigint not null",
        "title": "character varying(150) not null",
        "summary": "text not null",
        "content": "text not null",
        "created": "timestamp with time zone not null",
        "updated": "timestamp with time zone not null",
        "slug": "character varying(255) not null",
        "author_id": "bigint not null",
    },
    "articles_article_tags": {
        "id": "bigint not null",
        "article_id": "bigint not null",
        "tag_id": "bigint not null",
    },
    "articles_article_favorites": {
        "id": "bigint not null",
        "article_id": "bigint not null",
        "user_id": "bigint not null",
    },
    "comments_comment": {
        "id": "bigint not null",
        "content": "text not null",
        "created": "timestamp with time zone not null",
        "updated": "timestamp with time zone not null",
        "article_id": "bigint not null",
        "author_id": "bigint not null",
    },
}


def generate() -> Iterator[tuple[str, list[Row]]]:
    """Yields each table in `COLUMNS` with its rows."""
    rng = random.Random(SEED)

    # User 1 is the most popular author.
    password = make_password(PASSWORD, salt=PASSWORD_SALT)
    joined = _dates(rng, USERS_JOIN_FROM, ARTICLES_FROM, USERS)
    yield "accounts_user", [
        (
            user,
            password,
            None,
            False,
            False,
            True,
            joined[user - 1],
            f"user-{user}@example.com",
            f"user-{user}",
            _text(rng, 5, 30),
            f"https://example.com/images/user-{user}.png",
        )
        for user in range(1, USERS + 1)
    ]

    follows: set[tuple[int, int]] = set()
    while len(follows) < FOLLOWS:
        author, follower = _popular(rng, USERS), rng.randint(1, USERS)
        if author != follower:
            follows.add((author, follower))
    yield "accounts_user_followers", _numbered(_shuffled(rng, follows))

    yield "articles_tag", [(tag, f"tag-{tag}") for tag in range(1, TAGS + 1)]

    # Ids follow the publishing order, as they would in a real blog. The number in a title is the
    # article's popularity rank, which has nothing to do with its age.
    published = _dates(rng, ARTICLES_FROM, END, ARTICLES)
    ranks = _shuffled(rng, range(1, ARTICLES + 1))
    article_of_rank = {rank: article for article, rank in enumerate(ranks, start=1)}
    yield "articles_article", [
        (
            article,
            f"Article {rank}",
            _text(rng, 8, 25),
            "\n\n".join(_text(rng, 40, 120) for _ in range(rng.randint(3, 10))),
            created,
            created,
            f"article-{rank}",
            _popular(rng, USERS),
        )
        for article, (rank, created) in enumerate(zip(ranks, published, strict=True), start=1)
    ]

    article_tags = [
        (article, tag)
        for article in range(1, ARTICLES + 1)
        for tag in sorted({_popular(rng, TAGS) for _ in range(rng.randint(1, 5))})
    ]
    yield "articles_article_tags", _numbered(article_tags)

    favorites: set[tuple[int, int]] = set()
    while len(favorites) < FAVORITES:
        favorites.add((article_of_rank[_popular(rng, ARTICLES)], rng.randint(1, USERS)))
    yield "articles_article_favorites", _numbered(_shuffled(rng, favorites))

    comments = []
    for _ in range(COMMENTS):
        article = article_of_rank[_popular(rng, ARTICLES)]
        created = _date(rng, published[article - 1], END)
        comments.append((_text(rng, 5, 60), created, created, article, rng.randint(1, USERS)))
    comments.sort(key=lambda comment: comment[1])
    yield "comments_comment", _numbered(comments)


def _popular(rng: random.Random, count: int) -> int:
    """A random rank from 1 to `count`, where a lower rank is more likely."""
    steepness = (count + POPULARITY_SPREAD) / POPULARITY_SPREAD
    rank = int(POPULARITY_SPREAD * (steepness ** rng.random() - 1)) + 1
    return min(rank, count)


def _numbered(rows: list[Row]) -> list[Row]:
    return [(number, *row) for number, row in enumerate(rows, start=1)]


def _shuffled(rng: random.Random, values) -> list:
    # Sorted first, because the order of a set isn't guaranteed.
    result = sorted(values)
    rng.shuffle(result)
    return result


def _date(rng: random.Random, start: datetime, end: datetime) -> datetime:
    return start + timedelta(seconds=rng.randrange(int((end - start).total_seconds())))


def _dates(rng: random.Random, start: datetime, end: datetime, count: int) -> list[datetime]:
    """Different dates in ascending order, so that sorting by date has only one right answer."""
    seconds = rng.sample(range(int((end - start).total_seconds())), count)
    return [start + timedelta(seconds=second) for second in sorted(seconds)]


def _text(rng: random.Random, shortest: int, longest: int) -> str:
    """A sentence with a random number of words."""
    return " ".join(rng.choices(WORDS, k=rng.randint(shortest, longest))).capitalize() + "."
