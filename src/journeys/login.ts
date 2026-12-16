import { logIn } from "../clients/users.ts";
import { datasetPassword, pickUserEmail } from "../data/dataset.ts";
import { checkResponse, hasText } from "./checks.ts";

/** A user from the Dataset logs in. Only the login test runs it, because it is slow on purpose. */
export function login(): void {
  checkResponse(
    logIn({ email: pickUserEmail(), password: datasetPassword }),
    "login",
    200,
    ({ user }) => hasText(user, "username", "token"),
  );
}
