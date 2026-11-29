"""Values several parts of the agent share."""

# The lowest scores of the Strong fit and Possible fit labels.
STRONG_FIT_SCORE = 70
POSSIBLE_FIT_SCORE = 50

# Seconds an HTTP request to a job board, Supabase or Hacker News may take.
HTTP_TIMEOUT = 30
USER_AGENT = "job-finder"

# Claude Haiku 5.5 prices: dollars per million tokens of each kind, and per web search.
TOKEN_PRICES = {
    "input_tokens": 0.10,
    "output_tokens": 0.50,
    "cache_read_input_tokens": 0.01,
    "cache_creation_input_tokens": 0.125,
}
WEB_SEARCH_PRICE = 0.01
