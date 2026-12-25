---
"@allma/core-cdk": patch
---

Update `postal-mime` to 4 and `langsmith` to 0.16. For inbound email, `cc`, `bcc` and `replyTo` now keep the order of the message, header values keep folded whitespace, and the body of a multipart email has no added final newline.
