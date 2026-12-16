#!/usr/bin/env python3
"""Bibliographic metadata only. No local file access in tool arguments."""

import http.client
import json
import re
import sys
from pathlib import Path
from urllib.parse import quote, urlencode

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from protocol import PACKAGE_VERSION, serve, tool

TOOLS = [
    tool("search_papers", "Send public bibliographic keywords to Crossref and return citation metadata, not full text.",
         {"query": {"type": "string", "minLength": 1, "maxLength": 300},
          "limit": {"type": "integer", "minimum": 1, "maximum": 10, "default": 5}}, ["query"], online=True),
    tool("lookup_doi", "Check a DOI against Crossref. Sends only the DOI and returns citation metadata.",
         {"doi": {"type": "string", "minLength": 1, "maxLength": 250}}, ["doi"], online=True),
]
MAX_RESPONSE = 2 * 1024 * 1024


def fetch(endpoint):
    connection = http.client.HTTPSConnection("api.crossref.org", timeout=12)
    try:
        connection.request("GET", endpoint, headers={"User-Agent": f"AshScience/{PACKAGE_VERSION}", "Accept": "application/json"})
        response = connection.getresponse()
        if response.status == 404:
            raise ValueError("No Crossref record found.")
        if response.status != 200:
            raise ValueError(f"Crossref returned HTTP {response.status}. Try again later.")
        data = response.read(MAX_RESPONSE + 1)
        if len(data) > MAX_RESPONSE:
            raise ValueError("Crossref response too large. Narrow the query.")
        return json.loads(data)["message"]
    except (OSError, http.client.HTTPException) as exc:
        raise ValueError("Cannot reach Crossref. Check network access and try again.") from exc
    finally:
        connection.close()


def clean(text):
    if not isinstance(text, str):
        return ""
    return " ".join(text.split())[:400]


def citation(item):
    doi = clean(item["DOI"])
    if not re.fullmatch(r"10\.\d{4,9}/\S+", doi):
        raise ValueError("Unexpected DOI from Crossref.")
    names = item.get("author", [])
    authors = []
    for author in names[:8]:
        text = clean(author.get("name")) or " ".join(
            filter(None, [clean(author.get("given")), clean(author.get("family"))]))
        if text:
            authors.append(text[:100])
    date = item.get("published", {}).get("date-parts", [[None]])[0][0]
    return {"doi": doi, "type": clean(item.get("type")), "url": "https://doi.org/" + quote(doi, safe="/"),
            "title": clean((item.get("title") or [""])[0]), "authors": authors,
            "authors_truncated": len(names) > 8, "year": date if type(date) is int else None,
            "venue": clean((item.get("container-title") or [""])[0])}


def invoke(name, args):
    try:
        if name == "lookup_doi":
            doi = re.sub(r"^(https?://(dx\.)?doi\.org/|doi:\s*)", "", args["doi"].strip(), flags=re.I)
            if not re.fullmatch(r"10\.\d{4,9}/\S+", doi):
                raise ValueError("Expected a DOI such as 10.1234/example.")
            record = citation(fetch("/works/" + quote(doi, safe="")))
            if record["doi"].casefold() != doi.casefold():
                raise ValueError("Crossref returned a different DOI.")
            records = [record]
        else:
            limit = args.get("limit", 5)
            query = urlencode({"query.bibliographic": args["query"], "rows": limit,
                               "filter": "type:journal-article,type:proceedings-article,type:posted-content",
                               "select": "DOI,title,author,published,container-title,type"})
            records = [citation(item) for item in fetch("/works?" + query)["items"][:limit]]
        return {"source": "Crossref", "records": records}
    except (KeyError, IndexError, TypeError, AttributeError, json.JSONDecodeError, RecursionError) as exc:
        raise ValueError("Unexpected response from Crossref.") from exc


if __name__ == "__main__":
    serve("literature", TOOLS, invoke)
