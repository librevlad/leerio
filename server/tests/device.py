"""A device of a listener, as the server sees it."""

import uuid


class Device:
    def __init__(self, client):
        self.client = client

    def read(self):
        """What the next writes are made over"""
        self.seen = self.client.get("/api/user/records").json()
        return self

    def of(self, kind):
        """Key → value, of the records that are there now"""
        rows = self.client.get("/api/user/records").json()["records"].get(kind, {})
        return {key: row["value"] for key, row in rows.items() if "value" in row}

    def write(self, kind, key, value, **more):
        """Over what this device has read last"""
        known = self.seen["records"].get(kind, {}).get(str(key), {})
        write = {"kind": kind, "key": str(key), "expected": known.get("rev"), "value": value, "mark": uuid.uuid4().hex}
        body = {"server": self.seen["server"], "writes": [write | more]}
        answer = self.client.post("/api/user/records", json=body)
        assert answer.status_code == 200, answer.text
        return answer.json()[0]

    def save(self, kind, key, value):
        """Read and written at once, when nothing else is going on"""
        answer = self.read().write(kind, key, value)
        assert "rev" in answer, answer
        return answer
